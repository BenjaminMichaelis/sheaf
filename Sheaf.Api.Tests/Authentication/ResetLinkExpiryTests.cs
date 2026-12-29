using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

using Sheaf.Core.Authentication;
using Sheaf.Data;
using Sheaf.Email;
using Sheaf.Endpoints;

namespace Sheaf.Api.Tests.Authentication;

/// <summary>
/// README "Accounts and email verification": a reset link stops working when it expires. Identity reads the real clock
/// for this, not the app's TimeProvider, so instead of waiting an hour these tests give links no lifetime at all.
/// </summary>
public class ResetLinkExpiryTests : InMemoryApiTest
{
    private const string Password = "Expiry-test-Password1!";
    private const string NewPassword = "Expiry-new-Password2!";
    private readonly CapturingOutbox _outbox = new();

    protected override void ConfigureTestServices(IServiceCollection services)
    {
        base.ConfigureTestServices(services);
        services.RemoveAll<IEmailOutbox>();
        services.AddSingleton<IEmailOutbox>(_outbox);
        services.Configure<PasswordResetTokenProviderOptions>(options => options.TokenLifespan = TimeSpan.Zero);
    }

    [Test]
    public async Task ResetPassword_ExpiredLink_Returns400AndKeepsPassword()
    {
        using HttpClient client = CreateClient();
        string email = $"{Guid.NewGuid():N}@example.com";
        ApplicationUser user = new() { UserName = email, Email = email, EmailConfirmed = true, FirstName = "Ada", LastName = "Expiry" };
        await InScopeAsync(async services =>
        {
            IdentityResult created = await services.GetRequiredService<UserManager<ApplicationUser>>().CreateAsync(user, Password);
            await Assert.That(created.Succeeded).IsTrue();
        });
        using (await client.PostAsJsonAsync("/api/auth/forgot-password", new EmailRequest(email))) { }
        (string UserId, string Token) link = _outbox.LatestResetLink(email);

        using HttpResponseMessage reset = await client.PostAsJsonAsync("/api/auth/reset-password",
            new ResetPasswordRequest(link.UserId, link.Token, NewPassword));

        await Assert.That(reset.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        using JsonDocument problem = JsonDocument.Parse(await reset.Content.ReadAsStringAsync());
        await Assert.That(problem.RootElement.GetProperty("errors").TryGetProperty(nameof(ResetPasswordRequest.Token), out _)).IsTrue();
        using HttpResponseMessage login = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(email, Password));
        await Assert.That(login.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }
}
