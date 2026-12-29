using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;

using Sheaf.Data;
using Sheaf.Email;
using Sheaf.Endpoints;

namespace Sheaf.Api.Tests.Authentication;

/// <summary>
/// A reset link still works when another save to the account (a stranger's failed sign-in, say) lands while the reset
/// is being saved: that save changes the account's concurrency stamp but not its security stamp, so the link is good.
/// </summary>
public class ResetPasswordConcurrencyTests : InMemoryApiTest
{
    private const string Password = "Concurrency-test-Password1!";
    private const string NewPassword = "Concurrency-new-Password2!";
    private readonly CapturingOutbox _outbox = new();
    private readonly InterferingHasher _hasher = new();

    protected override void ConfigureTestServices(IServiceCollection services)
    {
        base.ConfigureTestServices(services);
        services.RemoveAll<IEmailOutbox>();
        services.AddSingleton<IEmailOutbox>(_outbox);
        services.RemoveAll<IPasswordHasher<ApplicationUser>>();
        services.AddSingleton<IPasswordHasher<ApplicationUser>>(sp =>
            _hasher.Wrapping(new PasswordHasher<ApplicationUser>(sp.GetService<IOptions<PasswordHasherOptions>>()), sp));
    }

    [Test]
    public async Task ResetPassword_AnotherSaveToTheAccountMeanwhile_StillResetsAndSignsIn()
    {
        using HttpClient client = CreateClient();
        (string Email, (string UserId, string Token) Link) account = await AccountWithResetLinkAsync(client);
        _hasher.Interfere(account.Email, NewPassword, Interference.FailedSignIn, times: 1);

        using HttpResponseMessage reset = await ResetAsync(client, account.Link);

        await Assert.That(_hasher.Interferences).IsEqualTo(1);
        await Assert.That(reset.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await Assert.That(await LoginStatusAsync(client, account.Email, NewPassword)).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task ResetPassword_OtherSavesKeepGettingInFirst_Returns400WithoutRefusingTheLink()
    {
        using HttpClient client = CreateClient();
        (string Email, (string UserId, string Token) Link) account = await AccountWithResetLinkAsync(client);
        _hasher.Interfere(account.Email, NewPassword, Interference.FailedSignIn, times: int.MaxValue);

        using HttpResponseMessage reset = await ResetAsync(client, account.Link);

        await Assert.That(reset.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        using JsonDocument problem = JsonDocument.Parse(await reset.Content.ReadAsStringAsync());
        JsonElement errors = problem.RootElement.GetProperty("errors");
        await Assert.That(errors.TryGetProperty(nameof(ResetPasswordRequest.Token), out _)).IsFalse();
        await Assert.That(errors.GetProperty("")[0].GetString()).Contains("Try again");
        // It retried before giving up; the failed sign-ins it acted out stay short of a lockout.
        int lockoutAttempts = Factory.Services.GetRequiredService<IOptions<IdentityOptions>>().Value.Lockout.MaxFailedAccessAttempts;
        await Assert.That(_hasher.Interferences).IsGreaterThan(1).And.IsLessThan(lockoutAttempts);
        await Assert.That(await LoginStatusAsync(client, account.Email, Password)).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task ResetPassword_AccountDeletedMeanwhile_AnswersLikeWrongLink()
    {
        using HttpClient client = CreateClient();
        (string Email, (string UserId, string Token) Link) account = await AccountWithResetLinkAsync(client);
        _hasher.Interfere(account.Email, NewPassword, Interference.Delete, times: 1);

        using HttpResponseMessage reset = await ResetAsync(client, account.Link);

        await Assert.That(_hasher.Interferences).IsEqualTo(1);
        await Assert.That(reset.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        using JsonDocument problem = JsonDocument.Parse(await reset.Content.ReadAsStringAsync());
        await Assert.That(problem.RootElement.GetProperty("errors").TryGetProperty(nameof(ResetPasswordRequest.Token), out _)).IsTrue();
    }

    private async Task<(string Email, (string UserId, string Token) Link)> AccountWithResetLinkAsync(HttpClient client)
    {
        string email = $"{Guid.NewGuid():N}@example.com";
        await InScopeAsync(async services =>
        {
            ApplicationUser user = new() { UserName = email, Email = email, EmailConfirmed = true, FirstName = "Ada", LastName = "Race" };
            IdentityResult created = await services.GetRequiredService<UserManager<ApplicationUser>>().CreateAsync(user, Password);
            await Assert.That(created.Succeeded).IsTrue();
        });
        using (await client.PostAsJsonAsync("/api/auth/forgot-password", new EmailRequest(email))) { }
        return (email, _outbox.LatestResetLink(email));
    }

    private static Task<HttpResponseMessage> ResetAsync(HttpClient client, (string UserId, string Token) link) =>
        client.PostAsJsonAsync("/api/auth/reset-password", new ResetPasswordRequest(link.UserId, link.Token, NewPassword));

    private static async Task<HttpStatusCode> LoginStatusAsync(HttpClient client, string email, string password)
    {
        using HttpResponseMessage login = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(email, password));
        return login.StatusCode;
    }

    private enum Interference
    {
        FailedSignIn,
        Delete,
    }

    /// <summary>
    /// When the reset hashes the new password, which it does after checking the link and before each save, saves or
    /// deletes the account from another scope, as a concurrent request would, as many times as the test asks.
    /// </summary>
    private sealed class InterferingHasher
    {
        private string? _email;
        private string? _password;
        private Interference _interference;
        private int _remaining;

        public int Interferences { get; private set; }

        public void Interfere(string email, string password, Interference interference, int times) =>
            (_email, _password, _interference, _remaining) = (email, password, interference, times);

        public IPasswordHasher<ApplicationUser> Wrapping(IPasswordHasher<ApplicationUser> inner, IServiceProvider services) =>
            new Interfering(this, inner, services);

        private sealed class Interfering(InterferingHasher owner, IPasswordHasher<ApplicationUser> inner, IServiceProvider services)
            : IPasswordHasher<ApplicationUser>
        {
            public string HashPassword(ApplicationUser user, string password)
            {
                if (owner._email is { } email && owner._remaining > 0 && password == owner._password)
                {
                    owner._remaining--;
                    using IServiceScope scope = services.CreateScope();
                    UserManager<ApplicationUser> users = scope.ServiceProvider.GetRequiredService<UserManager<ApplicationUser>>();
                    // Sync over async is fine here: there is no synchronization context, and one request runs at a time.
                    ApplicationUser? other = users.FindByEmailAsync(email).GetAwaiter().GetResult();
                    if (other is not null)
                    {
                        IdentityResult result = owner._interference == Interference.Delete
                            ? users.DeleteAsync(other).GetAwaiter().GetResult()
                            : users.AccessFailedAsync(other).GetAwaiter().GetResult();
                        owner.Interferences += result.Succeeded ? 1 : 0;
                    }
                }
                return inner.HashPassword(user, password);
            }

            public PasswordVerificationResult VerifyHashedPassword(ApplicationUser user, string hashedPassword, string providedPassword) =>
                inner.VerifyHashedPassword(user, hashedPassword, providedPassword);
        }
    }
}
