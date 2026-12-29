using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;

using Sheaf.Core.Authentication;
using Sheaf.Data;
using Sheaf.Email;
using Sheaf.Endpoints;

namespace Sheaf.Api.Tests.Authentication;

/// <summary>The account email requirements in README "Accounts and email verification", through the HTTP API.</summary>
public class AccountEmailTests : InMemoryApiTest
{
    private const string Password = "Account-test-Password1!";
    private const string OtherPassword = "Account-other-Password2!";
    private const string ThirdPassword = "Account-third-Password3!";
    private const string CookieName = "__Host-sheaf";
    private const string EmailNotConfirmed = "tag:sheaf,2026:problems/email-not-confirmed";

    /// <summary>README: the wait between reset links doubles up to half an hour.</summary>
    private static readonly TimeSpan MaxResetLinkWait = TimeSpan.FromMinutes(30);
    private readonly CapturingOutbox _outbox = new();

    protected override void ConfigureTestServices(IServiceCollection services)
    {
        base.ConfigureTestServices(services);
        services.RemoveAll<IEmailOutbox>();
        services.AddSingleton<IEmailOutbox>(_outbox);
    }

    // The per-IP limiter runs on the real clock while these tests move a fake one, so a test that acts out a stranger's
    // many requests would hit it first. RequestSecurityTests covers the limiter. Startup reads the limit while building
    // the app, so it is set as a host setting rather than test configuration, which is applied later.
    protected override void ConfigureWebHostBuilder(IWebHostBuilder builder)
    {
        base.ConfigureWebHostBuilder(builder);
        builder.UseSetting("Authentication:RateLimit:PermitLimit", "1000");
    }

    [Test]
    public async Task Register_NewAddress_EmailsCodeWithoutSigningIn()
    {
        using HttpClient client = CreateClient();
        string email = NewEmail();

        using HttpResponseMessage response = await RegisterAsync(client, email, Password);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        await Assert.That(response.Headers.Contains(HeaderNames.SetCookie)).IsFalse();
        await Assert.That(CapturingOutbox.CodeIn(_outbox.Single(email))).IsNotNull();
        await LoginRequiresVerificationAsync(client, email, Password);
    }

    [Test]
    public async Task Register_ConfirmedAddress_AnswersLikeNewAddressAndSendsNoticeWithoutCode()
    {
        using HttpClient client = CreateClient();
        ApplicationUser existing = await CreateUserAsync(confirmed: true);

        using HttpResponseMessage taken = await RegisterAsync(client, Address(existing), OtherPassword);
        using HttpResponseMessage fresh = await RegisterAsync(client, NewEmail(), OtherPassword);

        await Assert.That(taken.StatusCode).IsEqualTo(fresh.StatusCode);
        await Assert.That(await taken.Content.ReadAsStringAsync()).IsEqualTo(await fresh.Content.ReadAsStringAsync());
        await Assert.That(CapturingOutbox.CodeIn(_outbox.Single(Address(existing)))).IsNull();
        await LoginAsync(client, Address(existing), Password);
    }

    [Test]
    public async Task Register_InvalidInput_ReturnsFieldErrorsAndSendsNothing()
    {
        using HttpClient client = CreateClient();

        using HttpResponseMessage response = await client.PostAsJsonAsync("/api/auth/register",
            new RegisterRequest("not-an-email", Password, OtherPassword, " ", ""));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        JsonElement errors = await ErrorsAsync(response);
        foreach (string field in new[]
        {
            nameof(RegisterRequest.Email), nameof(RegisterRequest.ConfirmPassword),
            nameof(RegisterRequest.FirstName), nameof(RegisterRequest.LastName)
        })
        {
            await Assert.That(errors.TryGetProperty(field, out _)).IsTrue().Because(field);
        }
        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task Register_DisplayNameFormOfAnAddress_Returns400AndSendsNothing()
    {
        // MimeKit would deliver "Any text <victim@…>" to victim@…, so each variant would be another account mailing one
        // mailbox, past the per-account limits, with the attacker's text as the recipient's name.
        using HttpClient client = CreateClient();
        string victim = NewEmail();

        using HttpResponseMessage response = await RegisterAsync(client, $"Your account is locked <{victim}>", Password);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(response)).TryGetProperty(nameof(RegisterRequest.Email), out _)).IsTrue();
        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task Register_ExistingUnverifiedAccount_KeepsPasswordAndEmailsCode()
    {
        // Every account that existed before verification shipped is unverified, so this is the established-member case.
        using HttpClient client = CreateClient();
        ApplicationUser member = await CreateUserAsync(confirmed: false);

        using HttpResponseMessage response = await RegisterAsync(client, Address(member), OtherPassword);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        await Assert.That(CapturingOutbox.CodeIn(_outbox.Single(Address(member)))).IsNotNull();
        await LoginRequiresVerificationAsync(client, Address(member), Password);
        using HttpResponseMessage attackerPassword = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(Address(member), OtherPassword));
        await Assert.That(attackerPassword.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task Register_SameUnverifiedAddressTwiceWithinAMinute_SendsOneEmail()
    {
        using HttpClient client = CreateClient();
        string email = NewEmail();

        using (await RegisterAsync(client, email, Password)) { }
        using (await RegisterAsync(client, email, Password)) { }

        await Assert.That(_outbox.To(email).Count).IsEqualTo(1);
    }

    [Test]
    public async Task Register_AddressWithApostrophe_CreatesAccount()
    {
        using HttpClient client = CreateClient();
        string email = $"o'brien.{Guid.NewGuid():N}@example.com";

        using HttpResponseMessage response = await RegisterAsync(client, email, Password);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        await Assert.That(CapturingOutbox.CodeIn(_outbox.Single(email))).IsNotNull();
    }

    [Test]
    public async Task ConfirmEmail_CorrectCode_ConfirmsAndSignsIn()
    {
        using HttpClient client = CreateClient();
        string email = NewEmail();
        using (await RegisterAsync(client, email, Password)) { }

        using HttpResponseMessage response = await ConfirmAsync(client, email, Password, $" {_outbox.LatestCode(email)} ");

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        UserInfo info = await response.Content.ReadFromJsonAsync<UserInfo>() ?? throw new InvalidOperationException("No user info.");
        await Assert.That(info.IsAuthenticated).IsTrue();
        await Assert.That((info.Email, info.FirstName, info.LastName)).IsEqualTo((email, "Lena", "Leader"));
        await Assert.That(ReadCookie(response)).IsNotEmpty();
        await LoginAsync(client, email, Password);
    }

    [Test]
    public async Task ConfirmEmail_AddressRegisteredFirstBySomeoneElse_OwnersPasswordReplacesTheirs()
    {
        using HttpClient client = CreateClient();
        string email = NewEmail();
        using (await RegisterAsync(client, email, OtherPassword)) { }
        // The squatter never sees the code; the address owner registers and receives it.
        using (await RegisterAsync(client, email, Password)) { }
        Time.Advance(TimeSpan.FromMinutes(1));
        using (await ResendAsync(client, email)) { }

        using HttpResponseMessage confirmed = await ConfirmAsync(client, email, Password, _outbox.LatestCode(email));

        await Assert.That(confirmed.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await LoginAsync(client, email, Password);
        using HttpResponseMessage squatter = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(email, OtherPassword));
        await Assert.That(squatter.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task UpdateProfile_SignedIn_ChangesName()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        string cookie = await LoginAsync(client, Address(user), Password);

        using HttpResponseMessage response = await SendAsync(client, cookie, HttpMethod.Put, "/api/auth/profile",
            new UpdateProfileRequest(" Lena ", "Leader"));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        using HttpRequestMessage read = new(HttpMethod.Get, "/api/auth/user");
        read.Headers.Add(HeaderNames.Cookie, cookie);
        using HttpResponseMessage current = await client.SendAsync(read);
        UserInfo info = await current.Content.ReadFromJsonAsync<UserInfo>() ?? throw new InvalidOperationException("No user info.");
        await Assert.That((info.FirstName, info.LastName)).IsEqualTo(("Lena", "Leader"));
    }

    [Test]
    [Arguments("own", HttpStatusCode.OK)]
    [Arguments(null, HttpStatusCode.OK)]
    [Arguments("other", HttpStatusCode.Conflict)]
    [Arguments("not-an-id", HttpStatusCode.Conflict)]
    public async Task UpdateProfile_NamesAnAccount_RunsOnlyIfItIsTheOneSignedIn(string? named, HttpStatusCode expected)
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        ApplicationUser other = await CreateUserAsync(confirmed: true);
        string cookie = await LoginAsync(client, Address(user), Password);
        using HttpRequestMessage request = new(HttpMethod.Put, "/api/auth/profile")
        {
            Content = JsonContent.Create(new UpdateProfileRequest("Lena", "Leader"))
        };
        request.Headers.Add(HeaderNames.Cookie, cookie);
        if (named is not null)
        {
            string value = named switch { "own" => user.Id, "other" => other.Id, _ => named };
            await Assert.That(request.Headers.TryAddWithoutValidation("X-Sheaf-Account", value)).IsTrue();
        }

        using HttpResponseMessage response = await client.SendAsync(request);

        await Assert.That(response.StatusCode).IsEqualTo(expected);
        string? firstName = null;
        await InScopeAsync(async services => firstName =
            (await services.GetRequiredService<UserManager<ApplicationUser>>().FindByIdAsync(user.Id))?.FirstName);
        await Assert.That(firstName).IsEqualTo(expected == HttpStatusCode.OK ? "Lena" : "Ada");
        if (expected == HttpStatusCode.Conflict)
        {
            using JsonDocument problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            await Assert.That(problem.RootElement.GetProperty("type").GetString())
                .IsEqualTo("tag:sheaf,2026:problems/account-header-conflict");
        }
    }

    [Test]
    public async Task Login_NamesThePreviousAccount_StillSignsIn()
    {
        using HttpClient client = CreateClient();
        ApplicationUser previous = await CreateUserAsync(confirmed: true);
        ApplicationUser next = await CreateUserAsync(confirmed: true);
        string cookie = await LoginAsync(client, Address(next), Password);
        using HttpRequestMessage request = new(HttpMethod.Post, "/api/auth/login")
        {
            Content = JsonContent.Create(new LoginRequest(Address(next), Password))
        };
        request.Headers.Add(HeaderNames.Cookie, cookie);
        request.Headers.Add("X-Sheaf-Account", previous.Id);

        using HttpResponseMessage response = await client.SendAsync(request);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task UpdateProfile_BlankName_ReturnsFieldError()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        string cookie = await LoginAsync(client, Address(user), Password);

        using HttpResponseMessage response = await SendAsync(client, cookie, HttpMethod.Put, "/api/auth/profile",
            new UpdateProfileRequest(" ", "Leader"));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(response)).TryGetProperty(nameof(UpdateProfileRequest.FirstName), out _)).IsTrue();
    }

    [Test]
    public async Task UpdateProfile_Anonymous_Returns401()
    {
        using HttpClient client = CreateClient();

        using HttpResponseMessage response = await client.PutAsJsonAsync("/api/auth/profile", new UpdateProfileRequest("Lena", "Leader"));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task ConfirmEmail_CodeOlderThanTenMinutes_Returns400()
    {
        using HttpClient client = CreateClient();
        string email = NewEmail();
        using (await RegisterAsync(client, email, Password)) { }
        string code = _outbox.LatestCode(email);
        Time.Advance(TimeSpan.FromMinutes(10));

        using HttpResponseMessage response = await ConfirmAsync(client, email, Password, code);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await LoginRequiresVerificationAsync(client, email, Password);
    }

    [Test]
    public async Task ConfirmEmail_FiveWrongCodes_DiscardsCodeWithoutLockingSignIn()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: false);
        await LoginRequiresVerificationAsync(client, Address(user), Password);
        string code = _outbox.LatestCode(Address(user));

        for (int attempt = 0; attempt < 5; attempt++)
        {
            using HttpResponseMessage failed = await ConfirmAsync(client, Address(user), Password, WrongCode(code));
            await Assert.That(failed.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        }
        using HttpResponseMessage discarded = await ConfirmAsync(client, Address(user), Password, code);

        await Assert.That(discarded.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        // A locked account answers 401; an unlocked, unverified one asks for verification.
        await LoginRequiresVerificationAsync(client, Address(user), Password);
    }

    [Test]
    public async Task ConfirmEmail_FourWrongCodesThenRightOne_ConfirmsAndSignsIn()
    {
        // With the test above, pins the limit at exactly five: a fifth guess is still allowed.
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: false);
        await LoginRequiresVerificationAsync(client, Address(user), Password);
        string code = _outbox.LatestCode(Address(user));
        for (int attempt = 0; attempt < 4; attempt++)
        {
            using HttpResponseMessage failed = await ConfirmAsync(client, Address(user), Password, WrongCode(code));
            await Assert.That(failed.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        }

        using HttpResponseMessage confirmed = await ConfirmAsync(client, Address(user), Password, code);

        await Assert.That(confirmed.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task ConfirmEmail_UnknownAddress_AnswersLikeWrongCode()
    {
        using HttpClient client = CreateClient();
        string email = NewEmail();
        using (await RegisterAsync(client, email, Password)) { }

        using HttpResponseMessage unknown = await ConfirmAsync(client, NewEmail(), Password, "123456");
        using HttpResponseMessage wrong = await ConfirmAsync(client, email, Password, WrongCode(_outbox.LatestCode(email)));

        await Assert.That(unknown.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That(wrong.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(unknown)).GetRawText()).IsEqualTo((await ErrorsAsync(wrong)).GetRawText());
    }

    [Test]
    public async Task VerifyUserTokenAsync_GuessLoadedBeforeAnotherGuessSaved_RightGuessRejected()
    {
        // Two parallel guesses load the same state; the one that loses the save is rejected even if right, so parallel
        // requests can't get more guesses than the limit.
        ApplicationUser created = await CreateUserAsync(confirmed: false);
        await using AsyncServiceScope first = Factory.Services.CreateAsyncScope();
        await using AsyncServiceScope second = Factory.Services.CreateAsyncScope();
        UserManager<ApplicationUser> firstUsers = first.ServiceProvider.GetRequiredService<UserManager<ApplicationUser>>();
        UserManager<ApplicationUser> secondUsers = second.ServiceProvider.GetRequiredService<UserManager<ApplicationUser>>();
        ApplicationUser firstCopy = await firstUsers.FindByIdAsync(created.Id) ?? throw new InvalidOperationException("Not stored.");
        string code = await firstUsers.GenerateEmailConfirmationTokenAsync(firstCopy);
        ApplicationUser secondCopy = await secondUsers.FindByIdAsync(created.Id) ?? throw new InvalidOperationException("Not stored.");
        const string purpose = UserManager<ApplicationUser>.ConfirmEmailTokenPurpose;
        string provider = firstUsers.Options.Tokens.EmailConfirmationTokenProvider;

        bool wrongGuess = await firstUsers.VerifyUserTokenAsync(firstCopy, provider, purpose, WrongCode(code));
        bool staleRightGuess = await secondUsers.VerifyUserTokenAsync(secondCopy, provider, purpose, code);

        await Assert.That(wrongGuess).IsFalse();
        await Assert.That(staleRightGuess).IsFalse();
    }

    [Test]
    public async Task VerifyUserTokenAsync_WrongCodesInARowAcrossNewCodes_RejectsRightCodeUntilCoolOffPasses()
    {
        // Issuing a new code must not reset the count of wrong ones (NIST SP 800-63-4 §3.1.3.2).
        ApplicationUser created = await CreateUserAsync(confirmed: false);
        bool duringCoolOff = true;
        bool canIssueDuringCoolOff = true;
        bool afterCoolOff = false;
        await InScopeAsync(async services =>
        {
            UserManager<ApplicationUser> users = services.GetRequiredService<UserManager<ApplicationUser>>();
            ApplicationUser user = await users.FindByIdAsync(created.Id) ?? throw new InvalidOperationException("Not stored.");
            await GuessWrongAsync(users, user, EmailCodeTokenProvider.MaxConsecutiveFailures);

            duringCoolOff = await VerifyConfirmationAsync(users, user, await users.GenerateEmailConfirmationTokenAsync(user));
            canIssueDuringCoolOff = await services.GetRequiredService<EmailCodeTokenProvider>()
                .CanIssueAsync(users, user, UserManager<ApplicationUser>.ConfirmEmailTokenPurpose);
            Time.Advance(EmailCodeTokenProvider.FailureCoolOff);
            afterCoolOff = await VerifyConfirmationAsync(users, user, await users.GenerateEmailConfirmationTokenAsync(user));
        });

        await Assert.That(duringCoolOff).IsFalse();
        await Assert.That(canIssueDuringCoolOff).IsFalse();
        await Assert.That(afterCoolOff).IsTrue();
    }

    [Test]
    public async Task ValidateAsync_PasswordProvenCodeWhileCoolingOff_Accepted()
    {
        // Someone guessing at codes the owner never sees can't keep the owner, who knows the password, from verifying.
        ApplicationUser created = await CreateUserAsync(confirmed: false);
        bool canIssue = false;
        bool accepted = false;
        await InScopeAsync(async services =>
        {
            UserManager<ApplicationUser> users = services.GetRequiredService<UserManager<ApplicationUser>>();
            EmailCodeTokenProvider codes = services.GetRequiredService<EmailCodeTokenProvider>();
            ApplicationUser user = await users.FindByIdAsync(created.Id) ?? throw new InvalidOperationException("Not stored.");
            const string purpose = UserManager<ApplicationUser>.ConfirmEmailTokenPurpose;
            await GuessWrongAsync(users, user, EmailCodeTokenProvider.MaxConsecutiveFailures);

            canIssue = await codes.CanIssueAsync(users, user, purpose, passwordProven: true);
            string code = await codes.TryGenerateAsync(purpose, users, user, passwordProven: true)
                ?? throw new InvalidOperationException("Not issued.");
            accepted = await VerifyConfirmationAsync(users, user, code);
        });

        await Assert.That(canIssue).IsTrue();
        await Assert.That(accepted).IsTrue();
    }

    [Test]
    public async Task VerifyUserTokenAsync_RightCodeBetweenRunsOfWrongCodes_EndsTheRun()
    {
        ApplicationUser created = await CreateUserAsync(confirmed: false);
        bool first = false;
        bool second = false;
        await InScopeAsync(async services =>
        {
            UserManager<ApplicationUser> users = services.GetRequiredService<UserManager<ApplicationUser>>();
            ApplicationUser user = await users.FindByIdAsync(created.Id) ?? throw new InvalidOperationException("Not stored.");
            const int belowLimit = EmailCodeTokenProvider.MaxConsecutiveFailures - 1;

            await GuessWrongAsync(users, user, belowLimit);
            first = await VerifyConfirmationAsync(users, user, await users.GenerateEmailConfirmationTokenAsync(user));
            await GuessWrongAsync(users, user, belowLimit);
            second = await VerifyConfirmationAsync(users, user, await users.GenerateEmailConfirmationTokenAsync(user));
        });

        await Assert.That(first).IsTrue();
        await Assert.That(second).IsTrue();
    }

    [Test]
    public async Task Login_UnconfirmedWithCorrectPassword_Returns403ProblemAndEmailsCode()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: false);

        using HttpResponseMessage response = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(Address(user), Password));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
        using JsonDocument problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        await Assert.That(problem.RootElement.GetProperty("type").GetString()).IsEqualTo(EmailNotConfirmed);
        await Assert.That(response.Headers.Contains(HeaderNames.SetCookie)).IsFalse();
        using HttpResponseMessage confirmed = await ConfirmAsync(client, Address(user), Password, _outbox.LatestCode(Address(user)));
        await Assert.That(confirmed.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Login_UnconfirmedWithWrongPassword_AnswersLikeUnknownAccountAndSendsNothing()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: false);

        using HttpResponseMessage wrong = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(Address(user), OtherPassword));
        using HttpResponseMessage unknown = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(NewEmail(), OtherPassword));

        await Assert.That(wrong.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That(await wrong.Content.ReadAsStringAsync()).IsEqualTo(await unknown.Content.ReadAsStringAsync());
        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task Login_UnverifiedAfterDailyCodeCapUsedUp_StillEmailsWorkingCode()
    {
        // Someone else used up the anonymous daily cap; the owner signing in with the right password still gets a code.
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: false);
        await UseUpDailyConfirmationCodesAsync(user);

        await LoginRequiresVerificationAsync(client, Address(user), Password);
        using HttpResponseMessage confirmed = await ConfirmAsync(client, Address(user), Password, _outbox.LatestCode(Address(user)));

        await Assert.That(confirmed.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task Login_UnverifiedAfterSignInAllowanceUsedUp_SendsNoCode()
    {
        // Someone who registered another person's address knows the password; signing in must not send codes without end.
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: false);
        await IssueConfirmationCodesAsync(user, EmailCodeTokenProvider.MaxIssuedPerDayWithPassword);

        await LoginRequiresVerificationAsync(client, Address(user), Password);

        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task ValidateAsync_StoredCodeWithoutTheAppsKeys_Rejected()
    {
        // Reading the database isn't enough to check guesses offline: the stored code needs the app's Data Protection keys.
        ApplicationUser created = await CreateUserAsync(confirmed: false);
        bool withoutKeys = true;
        bool withKeys = false;
        await InScopeAsync(async services =>
        {
            UserManager<ApplicationUser> users = services.GetRequiredService<UserManager<ApplicationUser>>();
            ApplicationUser user = await users.FindByIdAsync(created.Id) ?? throw new InvalidOperationException("Not stored.");
            const string purpose = UserManager<ApplicationUser>.ConfirmEmailTokenPurpose;
            string code = await users.GenerateEmailConfirmationTokenAsync(user);

            withoutKeys = await new EmailCodeTokenProvider(Time, new EphemeralDataProtectionProvider())
                .ValidateAsync(purpose, code, users, user);
            withKeys = await services.GetRequiredService<EmailCodeTokenProvider>().ValidateAsync(purpose, code, users, user);
        });

        await Assert.That(withoutKeys).IsFalse();
        await Assert.That(withKeys).IsTrue();
    }

    [Test]
    public async Task ResendConfirmation_WithinAMinute_SendsOneCodeThenAnotherAfter()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: false);

        using (await ResendAsync(client, Address(user))) { }
        using (await ResendAsync(client, Address(user))) { }
        int withinMinute = _outbox.To(Address(user)).Count;
        Time.Advance(TimeSpan.FromMinutes(1));
        using HttpResponseMessage later = await ResendAsync(client, Address(user));

        await Assert.That(later.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        await Assert.That(withinMinute).IsEqualTo(1);
        await Assert.That(_outbox.To(Address(user)).Count).IsEqualTo(2);
    }

    [Test]
    public async Task ResendConfirmation_UnknownOrConfirmedAddress_Returns202AndSendsNothing()
    {
        using HttpClient client = CreateClient();
        ApplicationUser confirmed = await CreateUserAsync(confirmed: true);

        using HttpResponseMessage unknown = await ResendAsync(client, NewEmail());
        using HttpResponseMessage known = await ResendAsync(client, Address(confirmed));

        await Assert.That(unknown.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        await Assert.That(known.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task ResendConfirmation_DailyCodeCapUsedUp_SendsNothing()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: false);
        await UseUpDailyConfirmationCodesAsync(user);

        using HttpResponseMessage response = await ResendAsync(client, Address(user));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task CanIssueAsync_DailyCapSentToday_FalseUntilTheNextDay()
    {
        // Through HTTP the per-IP limiter (real clock, 10 a minute) would stop the requests first.
        ApplicationUser user = await CreateUserAsync(confirmed: false);
        await UseUpDailyConfirmationCodesAsync(user);
        bool sameDay = await CanIssueConfirmationAsync(user);
        Time.Advance(TimeSpan.FromDays(1));

        bool nextDay = await CanIssueConfirmationAsync(user);

        await Assert.That(sameDay).IsFalse();
        await Assert.That(nextDay).IsTrue();
    }

    [Test]
    public async Task ForgotPassword_UnknownAddress_Returns202AndSendsNothing()
    {
        using HttpClient client = CreateClient();

        using HttpResponseMessage response = await ForgotAsync(client, NewEmail());

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task ForgotPassword_TwiceWithinAMinute_SendsOneLink()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);

        using (await ForgotAsync(client, Address(user))) { }
        using (await ForgotAsync(client, Address(user))) { }

        await Assert.That(_outbox.To(Address(user)).Count).IsEqualTo(1);
    }

    [Test]
    public async Task ForgotPassword_OlderUnverifiedAccountsForOneMailbox_GetAtMostOneLinkAMinuteBetweenThem()
    {
        using HttpClient client = CreateClient();
        ApplicationUser owner = await CreateUserAsync(confirmed: true);
        // Accounts made before addresses had to be bare; the transport delivers both to the owner's mailbox.
        ApplicationUser named = await CreateUserAsync(confirmed: false, email: $"Ada <{Address(owner)}>");
        ApplicationUser shouted = await CreateUserAsync(confirmed: false, email: $"Eve <{Address(owner).ToUpperInvariant()}>");
        (int Named, int Shouted, int Owner) Sent() =>
            (_outbox.To(Address(named)).Count, _outbox.To(Address(shouted)).Count, _outbox.To(Address(owner)).Count);

        using (await ForgotAsync(client, Address(named))) { }
        using (await ForgotAsync(client, Address(shouted))) { }
        using (await ForgotAsync(client, Address(owner))) { }
        await Assert.That(Sent()).IsEqualTo((1, 0, 1));

        Time.Advance(TimeSpan.FromMinutes(1));
        using (await ForgotAsync(client, Address(shouted))) { }

        await Assert.That(Sent()).IsEqualTo((1, 1, 1));
    }

    [Test]
    public async Task ForgotPassword_OneOlderUnverifiedAccountRequestedOverAndOver_AnotherForThatMailboxStillGetsLinks()
    {
        using HttpClient client = CreateClient();
        string mailbox = $"{Guid.NewGuid():N}@example.com";
        ApplicationUser spammed = await CreateUserAsync(confirmed: false, email: $"Eve <{mailbox}>");
        ApplicationUser other = await CreateUserAsync(confirmed: false, email: $"Ada <{mailbox}>");

        // Someone always asks for the first account's link just before the other account's owner asks for theirs.
        for (int minute = 0; minute < 5; minute++)
        {
            using (await ForgotAsync(client, Address(spammed))) { }
            using (await ForgotAsync(client, Address(other))) { }
            Time.Advance(TimeSpan.FromMinutes(1));
        }

        // The first account's links go at minutes 0, 1 and 3, as its wait doubles, and the other's at 2 and 4.
        await Assert.That((_outbox.To(Address(spammed)).Count, _outbox.To(Address(other)).Count)).IsEqualTo((3, 2));
    }

    [Test]
    public async Task ForgotPassword_OlderUnverifiedAccountTookTheMailboxsMinute_VerifiedOneStillGetsItsLink()
    {
        using HttpClient client = CreateClient();
        string mailbox = $"{Guid.NewGuid():N}@example.com";
        ApplicationUser strangers = await CreateUserAsync(confirmed: false, email: $"Eve <{mailbox}>");
        ApplicationUser verified = await CreateUserAsync(confirmed: true, email: $"Ada <{mailbox}>");

        using (await ForgotAsync(client, Address(strangers))) { }
        using (await ForgotAsync(client, Address(verified))) { }

        await Assert.That((_outbox.To(Address(strangers)).Count, _outbox.To(Address(verified)).Count)).IsEqualTo((1, 1));
    }

    [Test]
    public async Task ForgotPassword_RequestedOverAndOver_WaitDoublesUpToHalfAnHour()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        List<int> waits = [];

        // Asks every minute for four hours, and records how many minutes passed before each link after the first.
        int minutesSinceLink = 0;
        for (int minute = 0; minute < 240; minute++, minutesSinceLink++)
        {
            int before = _outbox.To(Address(user)).Count;
            using (await ForgotAsync(client, Address(user))) { }
            if (_outbox.To(Address(user)).Count > before)
            {
                if (minute > 0)
                {
                    waits.Add(minutesSinceLink);
                }
                minutesSinceLink = 0;
            }
            Time.Advance(TimeSpan.FromMinutes(1));
        }

        await Assert.That(string.Join(", ", waits)).IsEqualTo("1, 2, 4, 8, 16, 30, 30, 30, 30, 30, 30");
        // The owner can always get a link that still works.
        await Assert.That(MaxResetLinkWait).IsLessThan(new PasswordResetTokenProviderOptions().TokenLifespan);
    }

    [Test]
    public async Task ForgotPassword_AfterPasswordWasReset_SendsAfterAMinuteAgain()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        // Asking every minute sends links at minutes 0, 1, 3, 7, 15 and 31, after which the wait is half an hour.
        for (int minute = 0; minute <= 31; minute++)
        {
            using (await ForgotAsync(client, Address(user))) { }
            Time.Advance(TimeSpan.FromMinutes(1));
        }
        int sent = _outbox.To(Address(user)).Count;
        using (await ForgotAsync(client, Address(user))) { }
        await Assert.That(_outbox.To(Address(user)).Count).IsEqualTo(sent);
        using (await ResetAsync(client, _outbox.LatestResetLink(Address(user)), OtherPassword)) { }

        Time.Advance(TimeSpan.FromMinutes(1));
        using (await ForgotAsync(client, Address(user))) { }

        await Assert.That(_outbox.To(Address(user)).Count).IsEqualTo(sent + 1);
    }

    [Test]
    public async Task ForgotPassword_ADayAfterTheLastLink_SendsAfterAMinuteAgain()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        await RequestResetLinksAsync(client, user, 5);
        Time.Advance(TimeSpan.FromDays(1));
        using (await ForgotAsync(client, Address(user))) { }
        int before = _outbox.To(Address(user)).Count;

        Time.Advance(TimeSpan.FromMinutes(1));
        using (await ForgotAsync(client, Address(user))) { }

        await Assert.That(_outbox.To(Address(user)).Count).IsEqualTo(before + 1);
    }

    [Test]
    public async Task ForgotPassword_Link_SaysWhenItExpires()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);

        using (await ForgotAsync(client, Address(user))) { }

        await Assert.That(_outbox.Single(Address(user)).Body).Contains("It expires in 1 hour ");
    }

    [Test]
    public async Task ResetPassword_EmailedLink_ChangesPasswordVerifiesEmailAndSignsIn()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: false);
        using (await ForgotAsync(client, Address(user))) { }

        using HttpResponseMessage reset = await ResetAsync(client, _outbox.LatestResetLink(Address(user)), OtherPassword);

        await Assert.That(reset.StatusCode).IsEqualTo(HttpStatusCode.OK);
        UserInfo info = await reset.Content.ReadFromJsonAsync<UserInfo>() ?? throw new InvalidOperationException("No user info.");
        await Assert.That((info.IsAuthenticated, info.Email)).IsEqualTo((true, Address(user)));
        await Assert.That(await IsSignedInAsync(client, ReadCookie(reset))).IsTrue();
        await LoginAsync(client, Address(user), OtherPassword);
        using HttpResponseMessage oldPassword = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(Address(user), Password));
        await Assert.That(oldPassword.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task ResetPassword_LockedOutAccount_LiftsLockoutAndSignsIn()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        await LockOutAsync(client, user);
        using (await ForgotAsync(client, Address(user))) { }

        using HttpResponseMessage reset = await ResetAsync(client, _outbox.LatestResetLink(Address(user)), ThirdPassword);

        await Assert.That(reset.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await LoginAsync(client, Address(user), ThirdPassword);
    }

    [Test]
    public async Task ResetPassword_StrangerRequestedManyLinksAndGuessedTokens_OwnerStillResetsFromLockout()
    {
        // The audit's lockout finding: someone who knows the address locks the account and uses up whatever limits
        // reset has. Reset is the owner's way out, so nothing a stranger does may stop it working.
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        await RequestResetLinksAsync(client, user, EmailCodeTokenProvider.MaxIssuedPerDay + 1);
        for (int guess = 0; guess < EmailCodeTokenProvider.MaxConsecutiveFailures; guess++)
        {
            using HttpResponseMessage wrong = await ResetAsync(client, (user.Id, $"wrong-{guess}"), OtherPassword);
            await Assert.That(wrong.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        }
        await LockOutAsync(client, user);
        int sentBefore = _outbox.To(Address(user)).Count;

        using (await ForgotAsync(client, Address(user))) { }
        using HttpResponseMessage reset = await ResetAsync(client, _outbox.LatestResetLink(Address(user)), ThirdPassword);

        await Assert.That(_outbox.To(Address(user)).Count).IsEqualTo(sentBefore + 1);
        await Assert.That(reset.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task ResetPassword_EarlierLinkAfterNewerOnesWereSent_StillWorks()
    {
        // A stranger asking for more links mustn't void the one the owner is about to open.
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        using (await ForgotAsync(client, Address(user))) { }
        (string UserId, string Token) earlier = _outbox.LatestResetLink(Address(user));
        await RequestResetLinksAsync(client, user, 3);

        using HttpResponseMessage reset = await ResetAsync(client, earlier, OtherPassword);

        await Assert.That(reset.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task ResetPassword_OtherSessionAfterCookieCheckInterval_IsSignedOut()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        string otherSession = await LoginAsync(client, Address(user), Password);
        await Assert.That(await IsSignedInAsync(client, otherSession)).IsTrue();
        using (await ForgotAsync(client, Address(user))) { }
        using (await ResetAsync(client, _outbox.LatestResetLink(Address(user)), OtherPassword)) { }
        Time.Advance(TimeSpan.FromMinutes(5) + TimeSpan.FromSeconds(1));

        bool signedIn = await IsSignedInAsync(client, otherSession);

        await Assert.That(signedIn).IsFalse();
    }

    [Test]
    public async Task ResetPassword_LinkUsedOnce_RejectedSecondTime()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        using (await ForgotAsync(client, Address(user))) { }
        (string UserId, string Token) link = _outbox.LatestResetLink(Address(user));
        using (HttpResponseMessage first = await ResetAsync(client, link, OtherPassword))
        {
            await Assert.That(first.StatusCode).IsEqualTo(HttpStatusCode.OK);
        }

        using HttpResponseMessage replay = await ResetAsync(client, link, ThirdPassword);

        await Assert.That(replay.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(replay)).TryGetProperty(nameof(ResetPasswordRequest.Token), out _)).IsTrue();
        await LoginAsync(client, Address(user), OtherPassword);
    }

    [Test]
    public async Task ResetPassword_TokenForAnotherAccount_Returns400()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        ApplicationUser other = await CreateUserAsync(confirmed: true);
        using (await ForgotAsync(client, Address(other))) { }

        using HttpResponseMessage response = await ResetAsync(client, (user.Id, _outbox.LatestResetLink(Address(other)).Token), OtherPassword);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await LoginAsync(client, Address(user), Password);
        await LoginAsync(client, Address(other), Password);
    }

    [Test]
    public async Task ResetPassword_UnknownAccount_AnswersLikeWrongToken()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);

        using HttpResponseMessage unknown = await ResetAsync(client, (Guid.NewGuid().ToString(), "not-a-token"), OtherPassword);
        using HttpResponseMessage wrong = await ResetAsync(client, (user.Id, "not-a-token"), OtherPassword);

        await Assert.That(unknown.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(unknown)).GetRawText()).IsEqualTo((await ErrorsAsync(wrong)).GetRawText());
        await LoginAsync(client, Address(user), Password);
    }

    [Test]
    public async Task ChangeEmail_CodeFromNewAddress_MovesSignInAndNotifiesOldAddress()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        string oldEmail = Address(user);
        string newEmail = NewEmail();
        string cookie = await LoginAsync(client, oldEmail, Password);

        using HttpResponseMessage started = await PostAsync(client, cookie, "/api/auth/email", new ChangeEmailRequest(newEmail, Password));
        using HttpResponseMessage confirmed = await PostAsync(client, cookie, "/api/auth/email/confirm",
            new ConfirmEmailChangeRequest(newEmail, _outbox.LatestCode(newEmail)));

        await Assert.That(started.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        await Assert.That(confirmed.StatusCode).IsEqualTo(HttpStatusCode.OK);
        UserInfo info = await confirmed.Content.ReadFromJsonAsync<UserInfo>() ?? throw new InvalidOperationException("No user info.");
        await Assert.That(info.Email).IsEqualTo(newEmail);
        await Assert.That(CapturingOutbox.CodeIn(_outbox.Single(oldEmail))).IsNull();
        await LoginAsync(client, newEmail, Password);
        using HttpResponseMessage oldLogin = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(oldEmail, Password));
        await Assert.That(oldLogin.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task ChangeEmail_WrongPassword_Returns400AndSendsNothing()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        string cookie = await LoginAsync(client, Address(user), Password);

        using HttpResponseMessage response = await PostAsync(client, cookie, "/api/auth/email", new ChangeEmailRequest(NewEmail(), OtherPassword));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(response)).TryGetProperty(nameof(ChangeEmailRequest.CurrentPassword), out _)).IsTrue();
        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task ChangeEmail_AddressOfAnotherAccount_AnswersLikeFreeAddressAndSendsNoticeWithoutCode()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        ApplicationUser other = await CreateUserAsync(confirmed: true);
        string cookie = await LoginAsync(client, Address(user), Password);

        using HttpResponseMessage taken = await PostAsync(client, cookie, "/api/auth/email", new ChangeEmailRequest(Address(other), Password));
        using HttpResponseMessage free = await PostAsync(client, cookie, "/api/auth/email", new ChangeEmailRequest(NewEmail(), Password));

        await Assert.That(taken.StatusCode).IsEqualTo(free.StatusCode);
        await Assert.That(await taken.Content.ReadAsStringAsync()).IsEqualTo(await free.Content.ReadAsStringAsync());
        await Assert.That(CapturingOutbox.CodeIn(_outbox.Single(Address(other)))).IsNull();
    }

    [Test]
    public async Task ChangeEmail_DisplayNameFormOfAnAddress_Returns400AndSendsNothing()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        string cookie = await LoginAsync(client, Address(user), Password);

        using HttpResponseMessage response = await PostAsync(client, cookie, "/api/auth/email",
            new ChangeEmailRequest($"Sheaf Support <{NewEmail()}>", Password));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await Assert.That((await ErrorsAsync(response)).TryGetProperty(nameof(ChangeEmailRequest.NewEmail), out _)).IsTrue();
        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task ChangeEmail_TakenAddressAfterCodeToOwnMailbox_VoidsThatCodeLikeAFreeAddress()
    {
        // The audit's email-change finding: whether the caller's earlier code still works must not show whether the
        // address they tried next has an account.
        using HttpClient client = CreateClient();
        ApplicationUser taken = await CreateUserAsync(confirmed: true);

        HttpStatusCode afterTaken = await CanaryConfirmAfterProbingAsync(client, Address(taken));
        HttpStatusCode afterFree = await CanaryConfirmAfterProbingAsync(client, NewEmail());

        await Assert.That(afterTaken).IsEqualTo(afterFree);
        await Assert.That(CapturingOutbox.CodeIn(_outbox.Single(Address(taken)))).IsNull();
    }

    /// <summary>
    /// As a fresh account: starts a change to a mailbox it owns, then to <paramref name="probed"/>, then confirms the
    /// first change with its code. Returns that confirmation's status.
    /// </summary>
    private async Task<HttpStatusCode> CanaryConfirmAfterProbingAsync(HttpClient client, string probed)
    {
        ApplicationUser prober = await CreateUserAsync(confirmed: true);
        string cookie = await LoginAsync(client, Address(prober), Password);
        string canary = NewEmail();
        using (await PostAsync(client, cookie, "/api/auth/email", new ChangeEmailRequest(canary, Password))) { }
        string canaryCode = _outbox.LatestCode(canary);
        using (HttpResponseMessage probe = await PostAsync(client, cookie, "/api/auth/email", new ChangeEmailRequest(probed, Password)))
        {
            await Assert.That(probe.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        }

        using HttpResponseMessage confirmed = await PostAsync(client, cookie, "/api/auth/email/confirm",
            new ConfirmEmailChangeRequest(canary, canaryCode));
        return confirmed.StatusCode;
    }

    [Test]
    public async Task ConfirmEmailChange_AddressTakenAfterCodeSent_Returns400AndKeepsOldEmail()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        string newEmail = NewEmail();
        string cookie = await LoginAsync(client, Address(user), Password);
        using (await PostAsync(client, cookie, "/api/auth/email", new ChangeEmailRequest(newEmail, Password))) { }
        string code = _outbox.LatestCode(newEmail);
        await CreateUserAsync(confirmed: true, newEmail);

        using HttpResponseMessage confirmed = await PostAsync(client, cookie, "/api/auth/email/confirm", new ConfirmEmailChangeRequest(newEmail, code));

        await Assert.That(confirmed.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await LoginAsync(client, Address(user), Password);
    }

    [Test]
    public async Task ConfirmEmailChange_PasswordResetAfterCodeSent_Returns400()
    {
        // A reset changes the security stamp, which voids codes sent before it.
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        string newEmail = NewEmail();
        using (await ForgotAsync(client, Address(user))) { }
        (string UserId, string Token) resetLink = _outbox.LatestResetLink(Address(user));
        string cookie = await LoginAsync(client, Address(user), Password);
        using (await PostAsync(client, cookie, "/api/auth/email", new ChangeEmailRequest(newEmail, Password))) { }
        string changeCode = _outbox.LatestCode(newEmail);
        using (await ResetAsync(client, resetLink, OtherPassword)) { }
        cookie = await LoginAsync(client, Address(user), OtherPassword);

        using HttpResponseMessage confirmed = await PostAsync(client, cookie, "/api/auth/email/confirm", new ConfirmEmailChangeRequest(newEmail, changeCode));

        await Assert.That(confirmed.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
    }

    [Test]
    public async Task ConfirmEmailChange_WrongCodesThenSignInAgain_CodeStaysDiscarded()
    {
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        string newEmail = NewEmail();
        string cookie = await LoginAsync(client, Address(user), Password);
        using (await PostAsync(client, cookie, "/api/auth/email", new ChangeEmailRequest(newEmail, Password))) { }
        string code = _outbox.LatestCode(newEmail);
        for (int attempt = 0; attempt < 5; attempt++)
        {
            using HttpResponseMessage failed = await PostAsync(client, cookie, "/api/auth/email/confirm",
                new ConfirmEmailChangeRequest(newEmail, WrongCode(code)));
            await Assert.That(failed.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        }
        // A successful sign-in clears the lockout counter; it must not give code guesses back.
        cookie = await LoginAsync(client, Address(user), Password);

        using HttpResponseMessage discarded = await PostAsync(client, cookie, "/api/auth/email/confirm",
            new ConfirmEmailChangeRequest(newEmail, code));

        await Assert.That(discarded.StatusCode).IsEqualTo(HttpStatusCode.BadRequest);
        await LoginAsync(client, Address(user), Password);
    }

    [Test]
    public async Task ConfirmEmailChange_DifferentlyCapitalizedAddress_ChangesEmail()
    {
        // Long addresses depend on SQL Server's column sizes, so AccountCodeStorageTests covers those.
        using HttpClient client = CreateClient();
        ApplicationUser user = await CreateUserAsync(confirmed: true);
        string newEmail = $"New.{Guid.NewGuid():N}@Example.com";
        string cookie = await LoginAsync(client, Address(user), Password);
        using (HttpResponseMessage started = await PostAsync(client, cookie, "/api/auth/email", new ChangeEmailRequest(newEmail, Password)))
        {
            await Assert.That(started.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        }

        using HttpResponseMessage confirmed = await PostAsync(client, cookie, "/api/auth/email/confirm",
            new ConfirmEmailChangeRequest(newEmail.ToLowerInvariant(), _outbox.LatestCode(newEmail)));

        await Assert.That(confirmed.StatusCode).IsEqualTo(HttpStatusCode.OK);
        await LoginAsync(client, newEmail, Password);
    }

    [Test]
    public async Task ChangeEmail_Anonymous_Returns401()
    {
        using HttpClient client = CreateClient();

        using HttpResponseMessage response = await client.PostAsJsonAsync("/api/auth/email", new ChangeEmailRequest(NewEmail(), Password));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    private static string NewEmail() => $"{Guid.NewGuid():N}@example.com";

    private static string Address(ApplicationUser user) => user.Email ?? throw new InvalidOperationException("User has no email.");

    private static string WrongCode(string code) => code == "000000" ? "111111" : "000000";

    private static Task<HttpResponseMessage> RegisterAsync(HttpClient client, string email, string password) =>
        client.PostAsJsonAsync("/api/auth/register", new RegisterRequest(email, password, password, "Lena", "Leader"));

    private static Task<HttpResponseMessage> ConfirmAsync(HttpClient client, string email, string password, string code) =>
        client.PostAsJsonAsync("/api/auth/confirm-email", new ConfirmEmailRequest(email, password, code));

    private static Task<HttpResponseMessage> ResendAsync(HttpClient client, string email) =>
        client.PostAsJsonAsync("/api/auth/resend-confirmation", new EmailRequest(email));

    private static Task<HttpResponseMessage> ForgotAsync(HttpClient client, string email) =>
        client.PostAsJsonAsync("/api/auth/forgot-password", new EmailRequest(email));

    private static Task<HttpResponseMessage> ResetAsync(HttpClient client, (string UserId, string Token) link, string newPassword) =>
        client.PostAsJsonAsync("/api/auth/reset-password", new ResetPasswordRequest(link.UserId, link.Token, newPassword));

    /// <summary>Locks the account the way a stranger can: wrong passwords until sign-in refuses even the right one.</summary>
    private async Task LockOutAsync(HttpClient client, ApplicationUser user)
    {
        int attempts = Factory.Services.GetRequiredService<IOptions<IdentityOptions>>().Value.Lockout.MaxFailedAccessAttempts;
        for (int attempt = 0; attempt < attempts; attempt++)
        {
            using (await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(Address(user), OtherPassword))) { }
        }
        using HttpResponseMessage locked = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(Address(user), Password));
        await Assert.That(locked.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    /// <summary>
    /// Asks for <paramref name="count"/> reset links through forgot-password, waiting out the longest wait between links
    /// before each and after the last, so every request sends one.
    /// </summary>
    private async Task RequestResetLinksAsync(HttpClient client, ApplicationUser user, int count)
    {
        int before = _outbox.To(Address(user)).Count;
        for (int sent = 0; sent < count; sent++)
        {
            Time.Advance(MaxResetLinkWait);
            using HttpResponseMessage response = await ForgotAsync(client, Address(user));
            await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Accepted);
        }
        Time.Advance(MaxResetLinkWait);
        await Assert.That(_outbox.To(Address(user)).Count).IsEqualTo(before + count);
    }

    private static Task<HttpResponseMessage> PostAsync(HttpClient client, string cookie, string path, object body) =>
        SendAsync(client, cookie, HttpMethod.Post, path, body);

    private static async Task<HttpResponseMessage> SendAsync(HttpClient client, string cookie, HttpMethod method, string path, object body)
    {
        using HttpRequestMessage request = new(method, path) { Content = JsonContent.Create(body) };
        request.Headers.Add(HeaderNames.Cookie, cookie);
        return await client.SendAsync(request);
    }

    private static async Task<bool> IsSignedInAsync(HttpClient client, string cookie)
    {
        using HttpRequestMessage request = new(HttpMethod.Get, "/api/auth/user");
        request.Headers.Add(HeaderNames.Cookie, cookie);
        using HttpResponseMessage response = await client.SendAsync(request);
        UserInfo info = await response.Content.ReadFromJsonAsync<UserInfo>() ?? throw new InvalidOperationException("No user info.");
        return info.IsAuthenticated;
    }

    private static async Task<string> LoginAsync(HttpClient client, string email, string password)
    {
        using HttpResponseMessage response = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(email, password));
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
        return ReadCookie(response);
    }

    /// <summary>Signs in to an unverified account, which answers 403 and emails a confirmation code.</summary>
    private static async Task LoginRequiresVerificationAsync(HttpClient client, string email, string password)
    {
        using HttpResponseMessage response = await client.PostAsJsonAsync("/api/auth/login", new LoginRequest(email, password));
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
    }

    private static string ReadCookie(HttpResponseMessage response) =>
        string.Join("; ", response.Headers.GetValues(HeaderNames.SetCookie)
            .Where(value => value.StartsWith(CookieName, StringComparison.Ordinal))
            .Select(value => value.Split(';', 2)[0]));

    private static async Task<JsonElement> ErrorsAsync(HttpResponseMessage response)
    {
        using JsonDocument problem = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return problem.RootElement.GetProperty("errors").Clone();
    }

    /// <summary>Issues the day's anonymous allowance of confirmation codes, as an attacker calling resend would.</summary>
    private Task UseUpDailyConfirmationCodesAsync(ApplicationUser created) =>
        IssueConfirmationCodesAsync(created, EmailCodeTokenProvider.MaxIssuedPerDay);

    /// <summary>Issues <paramref name="count"/> confirmation codes, then waits out the email cooldown.</summary>
    private async Task IssueConfirmationCodesAsync(ApplicationUser created, int count)
    {
        await InScopeAsync(async services =>
        {
            UserManager<ApplicationUser> users = services.GetRequiredService<UserManager<ApplicationUser>>();
            ApplicationUser user = await users.FindByIdAsync(created.Id) ?? throw new InvalidOperationException("Not stored.");
            for (int sent = 0; sent < count; sent++)
            {
                await users.GenerateEmailConfirmationTokenAsync(user);
            }
        });
        Time.Advance(TimeSpan.FromMinutes(2));
    }

    /// <summary>
    /// Makes <paramref name="count"/> wrong confirmation guesses, issuing a fresh code whenever the current one has used
    /// up its own guesses, so only the account-wide count can stop them.
    /// </summary>
    private static async Task GuessWrongAsync(UserManager<ApplicationUser> users, ApplicationUser user, int count)
    {
        string code = "";
        for (int guess = 0; guess < count; guess++)
        {
            if (guess % EmailCodeTokenProvider.MaxFailures == 0)
            {
                code = await users.GenerateEmailConfirmationTokenAsync(user);
            }
            await Assert.That(await VerifyConfirmationAsync(users, user, WrongCode(code))).IsFalse();
        }
    }

    private static Task<bool> VerifyConfirmationAsync(UserManager<ApplicationUser> users, ApplicationUser user, string code) =>
        users.VerifyUserTokenAsync(user, users.Options.Tokens.EmailConfirmationTokenProvider,
            UserManager<ApplicationUser>.ConfirmEmailTokenPurpose, code);

    private async Task<bool> CanIssueConfirmationAsync(ApplicationUser created)
    {
        bool canIssue = false;
        await InScopeAsync(async services =>
        {
            UserManager<ApplicationUser> users = services.GetRequiredService<UserManager<ApplicationUser>>();
            ApplicationUser user = await users.FindByIdAsync(created.Id) ?? throw new InvalidOperationException("Not stored.");
            canIssue = await services.GetRequiredService<EmailCodeTokenProvider>()
                .CanIssueAsync(users, user, UserManager<ApplicationUser>.ConfirmEmailTokenPurpose);
        });
        return canIssue;
    }

    private async Task<ApplicationUser> CreateUserAsync(bool confirmed, string? email = null)
    {
        email ??= NewEmail();
        ApplicationUser user = new() { UserName = email, Email = email, EmailConfirmed = confirmed, FirstName = "Ada", LastName = "Account" };
        await InScopeAsync(async services =>
        {
            IdentityResult result = await services.GetRequiredService<UserManager<ApplicationUser>>().CreateAsync(user, Password);
            await Assert.That(result.Succeeded).IsTrue();
        });
        return user;
    }
}
