using System.Net;
using System.Net.Http.Json;

using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;

using Sheaf.Data;
using Sheaf.Endpoints;

namespace Sheaf.Api.Tests.Authentication;

/// <summary>
/// README "Accounts and email verification": login answers an unknown address and a locked-out account after the same
/// password hashing as a wrong password, so response time doesn't show which addresses have accounts. Hashing is the
/// work that dominates the response time, so these tests count it.
/// </summary>
public class LoginHashingTests : InMemoryApiTest
{
    private const string Password = "Login-hashing-Password1!";
    private const string WrongPassword = "Login-hashing-Wrong2!";
    private readonly CountingPasswordHasher _hasher = new();

    protected override void ConfigureTestServices(IServiceCollection services)
    {
        base.ConfigureTestServices(services);
        services.RemoveAll<IPasswordHasher<ApplicationUser>>();
        services.AddSingleton<IPasswordHasher<ApplicationUser>>(sp =>
            _hasher.Wrapping(new PasswordHasher<ApplicationUser>(sp.GetService<IOptions<PasswordHasherOptions>>())));
    }

    [Test]
    public async Task Login_UnknownAddressOrLockedOutAccount_HashesLikeAWrongPassword()
    {
        using HttpClient client = CreateClient();
        string existing = await CreateUserAsync(confirmed: true);
        int lockoutAttempts = Factory.Services.GetRequiredService<IOptions<IdentityOptions>>().Value.Lockout.MaxFailedAccessAttempts;

        int wrongPassword = await HashesForLoginAsync(client, existing, WrongPassword);
        int unknownAddress = await HashesForLoginAsync(client, $"{Guid.NewGuid():N}@example.com", WrongPassword);
        for (int attempt = 2; attempt < lockoutAttempts; attempt++)
        {
            await HashesForLoginAsync(client, existing, WrongPassword);
        }
        int lockingAttempt = await HashesForLoginAsync(client, existing, WrongPassword);
        int lockedOut = await HashesForLoginAsync(client, existing, WrongPassword);

        await Assert.That(wrongPassword).IsEqualTo(1);
        await Assert.That(unknownAddress).IsEqualTo(wrongPassword);
        await Assert.That(lockingAttempt).IsEqualTo(wrongPassword);
        await Assert.That(lockedOut).IsEqualTo(wrongPassword);
        await Assert.That(await IsLockedOutAsync(existing)).IsTrue();
    }

    [Test]
    public async Task Login_UnverifiedLockedOutAccount_HashesLikeAWrongPassword()
    {
        using HttpClient client = CreateClient();
        string unverified = await CreateUserAsync(confirmed: false);
        int lockoutAttempts = Factory.Services.GetRequiredService<IOptions<IdentityOptions>>().Value.Lockout.MaxFailedAccessAttempts;
        for (int attempt = 0; attempt < lockoutAttempts; attempt++)
        {
            await HashesForLoginAsync(client, unverified, WrongPassword);
        }

        int lockedOut = await HashesForLoginAsync(client, unverified, WrongPassword);

        await Assert.That(lockedOut).IsEqualTo(1);
    }

    /// <summary>Signs in with a password that fails, and returns how many password hashes the request computed.</summary>
    private async Task<int> HashesForLoginAsync(HttpClient client, string email, string password)
    {
        int before = _hasher.Count;
        using HttpResponseMessage response = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(email, password));
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        return _hasher.Count - before;
    }

    private async Task<bool> IsLockedOutAsync(string email)
    {
        bool lockedOut = false;
        await InScopeAsync(async services =>
        {
            UserManager<ApplicationUser> users = services.GetRequiredService<UserManager<ApplicationUser>>();
            ApplicationUser? user = await users.FindByEmailAsync(email);
            await Assert.That(user).IsNotNull();
            lockedOut = user is not null && await users.IsLockedOutAsync(user);
        });
        return lockedOut;
    }

    private async Task<string> CreateUserAsync(bool confirmed)
    {
        string email = $"{Guid.NewGuid():N}@example.com";
        ApplicationUser user = new() { UserName = email, Email = email, EmailConfirmed = confirmed, FirstName = "Ada", LastName = "Account" };
        await InScopeAsync(async services =>
        {
            IdentityResult result = await services.GetRequiredService<UserManager<ApplicationUser>>().CreateAsync(user, Password);
            await Assert.That(result.Succeeded).IsTrue();
        });
        // Creating the account hashed its password; only login requests are counted.
        return email;
    }

    /// <summary>
    /// Counts hashes and hash checks, each of which runs the hasher's key derivation once. The tests send one request at
    /// a time, so a plain count is enough.
    /// </summary>
    private sealed class CountingPasswordHasher
    {
        public int Count { get; private set; }

        public IPasswordHasher<ApplicationUser> Wrapping(IPasswordHasher<ApplicationUser> inner) => new Counting(this, inner);

        private sealed class Counting(CountingPasswordHasher owner, IPasswordHasher<ApplicationUser> inner) : IPasswordHasher<ApplicationUser>
        {
            public string HashPassword(ApplicationUser user, string password)
            {
                owner.Count++;
                return inner.HashPassword(user, password);
            }

            public PasswordVerificationResult VerifyHashedPassword(ApplicationUser user, string hashedPassword, string providedPassword)
            {
                owner.Count++;
                return inner.VerifyHashedPassword(user, hashedPassword, providedPassword);
            }
        }
    }
}
