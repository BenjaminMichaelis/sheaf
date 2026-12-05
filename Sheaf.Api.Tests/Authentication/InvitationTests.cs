using System.Data.Common;
using System.Net.Http.Json;
using System.Text.RegularExpressions;

using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Net.Http.Headers;

using Sheaf.Core.Authentication;
using Sheaf.Data;
using Sheaf.Email;
using Sheaf.Endpoints;
using Sheaf.Services;

namespace Sheaf.Api.Tests.Authentication;

/// <summary>The invitation requirements in issue #184 Part B, through the HTTP API.</summary>
public partial class InvitationTests : ChurchApiTestBase
{
    private readonly CapturingOutbox _outbox = new();

    // Served under a path, so links must keep it.
    private const string WebAppUrl = "https://app.example/sheaf";

    protected override void ConfigureTestConfiguration(IConfigurationBuilder config)
    {
        base.ConfigureTestConfiguration(config);
        config.AddInMemoryCollection(new Dictionary<string, string?> { ["Email:WebAppUrl"] = WebAppUrl });
    }

    protected override void ConfigureTestServices(IServiceCollection services)
    {
        base.ConfigureTestServices(services);
        services.RemoveAll<IEmailOutbox>();
        services.AddSingleton<IEmailOutbox>(_outbox);
    }

    private readonly BeforeTransactionCommand _beforeTransactionCommand = new();

    private readonly BeforeSave _beforeSave = new();

    protected override void ConfigureDatabase(DbContextOptionsBuilder options) =>
        options.AddInterceptors(_beforeTransactionCommand, _beforeSave);

    [Test]
    public async Task InvitePerson_Admin_EmailsLinkWithChurchAndRoleButNothingAboutThePerson()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Priya", "Private", phone: "555-0199");
        string email = NewEmail();

        InvitationResponse invitation = await InviteAsync(f, person, email, ChurchMembershipRole.Staff);

        await Assert.That(invitation.Status).IsEqualTo(InvitationStatus.Pending);
        await Assert.That(invitation.ExpiresAt).IsEqualTo(Time.GetUtcNow().AddDays(7));
        EmailMessage message = _outbox.Single(email);
        string churchName = await ChurchNameAsync(f.ChurchId);
        await Assert.That(message.Subject).Contains(churchName);
        await Assert.That(message.Body).Contains("Staff");
        await Assert.That(LinkIn(message).ChurchId).IsEqualTo(f.ChurchId);
        await Assert.That(message.Body).DoesNotContain("Priya");
        await Assert.That(message.Body).DoesNotContain("Private");
        await Assert.That(message.Body).DoesNotContain("555-0199");
    }

    [Test]
    [Arguments(ChurchMembershipRole.Leader)]
    [Arguments(ChurchMembershipRole.Coordinator)]
    [Arguments(ChurchMembershipRole.Staff)]
    public async Task InvitePerson_BelowAdmin_ForbiddenAndSendsNothing(ChurchMembershipRole role)
    {
        Fixture f = await CreateFixtureAsync(role);
        Person person = await AddPersonAsync(f, "Ned", "Notinvited");

        using HttpResponseMessage response = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Post,
            $"/people/{person.Id}/invitations", new InvitationRequest(NewEmail(), ChurchMembershipRole.Leader));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task InvitePerson_MergedPerson_ConflictAndSendsNothing()
    {
        Fixture f = await CreateFixtureAsync();
        Person survivor = await AddPersonAsync(f, "Sam", "Same");
        Person duplicate = await AddPersonAsync(f, "Sam", "Same");
        await MergeAsync(f, survivor, duplicate);

        using HttpResponseMessage response = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Post,
            $"/people/{duplicate.Id}/invitations", new InvitationRequest(NewEmail(), ChurchMembershipRole.Leader));

        await AssertProblemAsync(response, HttpStatusCode.Conflict, InvitationProblems.PersonMergedType);
        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task InvitePerson_PersonMergedJustBeforeTheCheck_ConflictAndLeavesNoOpenInvitation()
    {
        Fixture f = await CreateFixtureAsync();
        Person survivor = await AddPersonAsync(f, "Rae", "Race");
        Person duplicate = await AddPersonAsync(f, "Rae", "Race");
        // Another Admin's merge commits just as the invitation starts to be saved.
        _beforeTransactionCommand.Run = () => MergeAsync(f, survivor, duplicate);

        using HttpResponseMessage response = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Post,
            $"/people/{duplicate.Id}/invitations", new InvitationRequest(NewEmail(), ChurchMembershipRole.Leader));

        await AssertProblemAsync(response, HttpStatusCode.Conflict, InvitationProblems.PersonMergedType);
        await Assert.That(_outbox.Messages).IsEmpty();
        await Assert.That(await ListAsync(f, duplicate.Id)).IsEmpty();
    }

    [Test]
    public async Task InvitePerson_PersonMergedAfterTheCheckPassed_ConflictAndLeavesNoOpenInvitation()
    {
        Fixture f = await CreateFixtureAsync();
        Person survivor = await AddPersonAsync(f, "Ray", "Race");
        Person duplicate = await AddPersonAsync(f, "Ray", "Race");
        // The invitation has found the person active and unmerged; another Admin's merge commits before it saves, as one
        // still in flight during the check would under read-committed snapshot.
        _beforeSave.Run = () => MergeAsync(f, survivor, duplicate);

        using HttpResponseMessage response = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Post,
            $"/people/{duplicate.Id}/invitations", new InvitationRequest(NewEmail(), ChurchMembershipRole.Leader));

        await AssertProblemAsync(response, HttpStatusCode.Conflict, InvitationProblems.ChangedType);
        await Assert.That(_outbox.Messages).IsEmpty();
        await Assert.That(await ListAsync(f, duplicate.Id)).IsEmpty();
    }

    [Test]
    public async Task InvitePerson_SecondInvitation_RevokesTheFirstSoOnlyTheNewLinkWorks()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Rae", "Resent");
        string email = NewEmail();
        InvitationResponse first = await InviteAsync(f, person, email);
        InvitationLink firstLink = LinkIn(_outbox.To(email)[0]);
        InvitationResponse second = await InviteAsync(f, person, email);
        InvitationLink secondLink = LinkIn(_outbox.To(email)[1]);
        (HttpClient client, string cookie) = await SignUpAsync(email);

        using HttpResponseMessage stale = await AcceptAsync(client, cookie, firstLink);
        using HttpResponseMessage fresh = await AcceptAsync(client, cookie, secondLink);

        await AssertProblemAsync(stale, HttpStatusCode.Gone, InvitationProblems.ClosedType);
        await Assert.That(fresh.StatusCode).IsEqualTo(HttpStatusCode.OK);
        InvitationResponse[] history = await ListAsync(f, person.Id);
        await Assert.That(history.Single(i => i.Id == first.Id).Status).IsEqualTo(InvitationStatus.Revoked);
        await Assert.That(history.Single(i => i.Id == first.Id).RevokedByName).IsEqualTo("Test User");
        await Assert.That(history.Single(i => i.Id == second.Id).Status).IsEqualTo(InvitationStatus.Accepted);
    }

    [Test]
    public async Task AcceptInvitation_AccountWithInvitedEmail_JoinsChurchLinksPersonAndSwitchesSession()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Lena", "Leader");
        string email = NewEmail();
        InvitationResponse invitation = await InviteAsync(f, person, email, ChurchMembershipRole.Staff);
        (HttpClient client, string cookie) = await SignUpAsync(email);

        using HttpResponseMessage response = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));

        UserInfo info = await ReadUserAsync(response);
        await Assert.That(info.CurrentChurch?.ChurchId).IsEqualTo(f.ChurchId);
        await Assert.That(info.CurrentChurch?.Role).IsEqualTo(ChurchMembershipRole.Staff);
        // The new cookie acts in the church straight away, with the invited role's access.
        using HttpResponseMessage people = await TrackerRequestAsync(client, ReadCookie(response), f.ChurchId,
            HttpMethod.Get, $"/people/{person.Id}");
        await Assert.That((await TrackerReadAsync<PersonResponse>(people)).CanEdit).IsTrue();
        await InChurchAsync(f.ChurchId, async db =>
            await Assert.That((await db.People.SingleAsync(p => p.Id == person.Id)).UserId).IsEqualTo(info.UserId));
        InvitationResponse accepted = (await ListAsync(f, person.Id)).Single(i => i.Id == invitation.Id);
        await Assert.That(accepted.Status).IsEqualTo(InvitationStatus.Accepted);
        await Assert.That(accepted.AcceptedAt).IsEqualTo(Time.GetUtcNow());
        await Assert.That(accepted.InvitedByName).IsEqualTo("Test User");
        await Assert.That(accepted.PersonName).IsEqualTo("Lena Leader");
    }

    [Test]
    public async Task AcceptInvitation_AddressDifferentlyCapitalized_Accepts()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Cas", "Case");
        string email = NewEmail();
        await InviteAsync(f, person, email.ToUpperInvariant());
        (HttpClient client, string cookie) = await SignUpAsync(email);

        using HttpResponseMessage response = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task AcceptInvitation_AccountWithAnotherEmail_ForbiddenAndInvitationStaysPending()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Ola", "Other");
        string email = NewEmail();
        InvitationResponse invitation = await InviteAsync(f, person, email);
        (HttpClient client, string cookie) = await SignUpAsync(NewEmail());

        using HttpResponseMessage response = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));

        await AssertProblemAsync(response, HttpStatusCode.Forbidden, InvitationProblems.EmailMismatchType);
        await Assert.That((await ListAsync(f, person.Id)).Single(i => i.Id == invitation.Id).Status).IsEqualTo(InvitationStatus.Pending);
        await AssertNotMemberAsync(f.ChurchId, cookie, client);
    }

    [Test]
    public async Task AcceptInvitation_SevenDaysLater_GoneAndListedAsExpired()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Eve", "Expired");
        string email = NewEmail();
        await InviteAsync(f, person, email);
        (HttpClient client, string cookie) = await SignUpAsync(email);
        Time.Advance(ChurchInvitation.Lifetime);

        using HttpResponseMessage response = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));

        await AssertProblemAsync(response, HttpStatusCode.Gone, InvitationProblems.ClosedType);
        await Assert.That((await ListAsync(f, person.Id)).Single().Status).IsEqualTo(InvitationStatus.Expired);
        await AssertNotMemberAsync(f.ChurchId, cookie, client);
    }

    [Test]
    public async Task AcceptInvitation_Revoked_GoneAndNothingChanges()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Rex", "Revoked");
        string email = NewEmail();
        InvitationResponse invitation = await InviteAsync(f, person, email);
        using HttpResponseMessage revoke = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Post,
            $"/invitations/{invitation.Id}/revoke");
        await Assert.That((await TrackerReadAsync<InvitationResponse>(revoke)).Status).IsEqualTo(InvitationStatus.Revoked);
        (HttpClient client, string cookie) = await SignUpAsync(email);

        using HttpResponseMessage response = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));

        await AssertProblemAsync(response, HttpStatusCode.Gone, InvitationProblems.ClosedType);
        await AssertNotMemberAsync(f.ChurchId, cookie, client);
    }

    [Test]
    public async Task RevokeInvitation_AlreadyAccepted_ConflictAndStaysAccepted()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Ada", "Accepted");
        string email = NewEmail();
        InvitationResponse invitation = await InviteAsync(f, person, email);
        (HttpClient client, string cookie) = await SignUpAsync(email);
        using HttpResponseMessage accepted = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));
        await Assert.That(accepted.StatusCode).IsEqualTo(HttpStatusCode.OK);

        using HttpResponseMessage response = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Post,
            $"/invitations/{invitation.Id}/revoke");

        await AssertProblemAsync(response, HttpStatusCode.Conflict, InvitationProblems.NotPendingType);
        await Assert.That((await ListAsync(f, person.Id)).Single().Status).IsEqualTo(InvitationStatus.Accepted);
    }

    [Test]
    public async Task RevokeInvitation_Expired_ConflictAndStaysExpired()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Eli", "Lapsed");
        InvitationResponse invitation = await InviteAsync(f, person, NewEmail());
        Time.Advance(ChurchInvitation.Lifetime);

        using HttpResponseMessage response = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Post,
            $"/invitations/{invitation.Id}/revoke");

        await AssertProblemAsync(response, HttpStatusCode.Conflict, InvitationProblems.NotPendingType);
        InvitationResponse listed = (await ListAsync(f, person.Id)).Single();
        await Assert.That(listed.Status).IsEqualTo(InvitationStatus.Expired);
        await Assert.That(listed.RevokedAt).IsNull();
    }

    [Test]
    public async Task AcceptInvitation_AcceptedLinkOpenedAgain_OnlySelectsTheChurch()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Tom", "Twice");
        string email = NewEmail();
        await InviteAsync(f, person, email, ChurchMembershipRole.Coordinator);
        (HttpClient client, string cookie) = await SignUpAsync(email);
        InvitationLink link = LinkIn(_outbox.Single(email));
        using HttpResponseMessage first = await AcceptAsync(client, cookie, link);
        await Assert.That(first.StatusCode).IsEqualTo(HttpStatusCode.OK);

        using HttpResponseMessage again = await AcceptAsync(client, ReadCookie(first), link);

        UserInfo info = await ReadUserAsync(again);
        await Assert.That(info.CurrentChurch?.Role).IsEqualTo(ChurchMembershipRole.Coordinator);
        await InChurchAsync(f.ChurchId, async db =>
            await Assert.That(await db.ChurchMemberships.CountAsync(m => m.UserId == info.UserId)).IsEqualTo(1));
    }

    [Test]
    public async Task AcceptInvitation_RaisesExistingRole_NewCookieHasTheRoleAndOldSessionsEnd()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Ria", "Raised");
        string email = NewEmail();
        ApplicationUser member = await CreateUserAsync(email);
        await InChurchAsync(f.ChurchId, async db =>
        {
            db.ChurchMemberships.Add(new ChurchMembership { UserId = member.Id, Role = ChurchMembershipRole.Leader });
            await db.SaveChangesAsync();
        });
        await InviteAsync(f, person, email, ChurchMembershipRole.Staff);
        using HttpClient client = CreateClient();
        (_, string oldCookie) = await LoginAsync(client, member);

        using HttpResponseMessage response = await AcceptAsync(client, oldCookie, LinkIn(_outbox.Single(email)));
        string newCookie = ReadCookie(response);

        // Staff may edit anyone; a Leader with no groups couldn't see this person at all.
        using HttpResponseMessage asStaff = await TrackerRequestAsync(client, newCookie, f.ChurchId, HttpMethod.Get, $"/people/{person.Id}");
        await Assert.That((await TrackerReadAsync<PersonResponse>(asStaff)).CanEdit).IsTrue();
        // A role change ends other sessions at their next cookie check, as any role change does.
        Time.Advance(TimeSpan.FromMinutes(5) + TimeSpan.FromSeconds(1));
        using HttpResponseMessage stale = await TrackerRequestAsync(client, oldCookie, f.ChurchId, HttpMethod.Get, $"/people/{person.Id}");
        await Assert.That(stale.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        using HttpResponseMessage current = await TrackerRequestAsync(client, newCookie, f.ChurchId, HttpMethod.Get, $"/people/{person.Id}");
        await Assert.That(current.StatusCode).IsEqualTo(HttpStatusCode.OK);
    }

    [Test]
    public async Task AcceptInvitation_SenderNoLongerAdmin_GoneAndNothingChanges()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Dan", "Demoted");
        string email = NewEmail();
        await InviteAsync(f, person, email, ChurchMembershipRole.Staff);
        await InChurchAsync(f.ChurchId, async db =>
        {
            (await db.ChurchMemberships.SingleAsync(m => m.UserId == f.Admin.Id)).Role = ChurchMembershipRole.Staff;
            await db.SaveChangesAsync();
        });
        (HttpClient client, string cookie) = await SignUpAsync(email);

        using HttpResponseMessage response = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));

        await AssertProblemAsync(response, HttpStatusCode.Gone, InvitationProblems.ClosedType);
        await AssertNotMemberAsync(f.ChurchId, cookie, client);
    }

    [Test]
    public async Task AcceptInvitation_PersonMadeInactiveAfterInviting_GoneAndNothingChanges()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Ivy", "Inactive");
        string email = NewEmail();
        await InviteAsync(f, person, email);
        await InChurchAsync(f.ChurchId, async db =>
        {
            (await db.People.SingleAsync(p => p.Id == person.Id)).IsActive = false;
            await db.SaveChangesAsync();
        });
        (HttpClient client, string cookie) = await SignUpAsync(email);

        using HttpResponseMessage response = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));

        await AssertProblemAsync(response, HttpStatusCode.Gone, InvitationProblems.ClosedType);
        await AssertNotMemberAsync(f.ChurchId, cookie, client);
        await InChurchAsync(f.ChurchId, async db =>
            await Assert.That((await db.People.SingleAsync(p => p.Id == person.Id)).UserId).IsNull());
    }

    [Test]
    public async Task AcceptInvitation_SessionOfAccountNoLongerVerified_UnauthorizedAndNothingChanges()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Una", "Unverified");
        string email = NewEmail();
        await InviteAsync(f, person, email);
        (HttpClient client, string cookie) = await SignUpAsync(email);
        await InScopeAsync(async services =>
        {
            var users = services.GetRequiredService<Microsoft.AspNetCore.Identity.UserManager<ApplicationUser>>();
            ApplicationUser user = await users.FindByEmailAsync(email) ?? throw new InvalidOperationException("Missing user.");
            user.EmailConfirmed = false;
            await users.UpdateAsync(user);
        });

        using HttpResponseMessage response = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
        await Assert.That((await ListAsync(f, person.Id)).Single().Status).IsEqualTo(InvitationStatus.Pending);
    }

    [Test]
    public async Task InvitePerson_InactivePerson_ConflictAndSendsNothing()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Iris", "Inactive");
        await InChurchAsync(f.ChurchId, async db =>
        {
            (await db.People.SingleAsync(p => p.Id == person.Id)).IsActive = false;
            await db.SaveChangesAsync();
        });

        using HttpResponseMessage response = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Post,
            $"/people/{person.Id}/invitations", new InvitationRequest(NewEmail(), ChurchMembershipRole.Leader));

        await AssertProblemAsync(response, HttpStatusCode.Conflict, InvitationProblems.PersonInactiveType);
        await Assert.That(_outbox.Messages).IsEmpty();
    }

    [Test]
    public async Task RevokeInvitation_AdminOfAnotherChurch_NotFoundAndNotListed()
    {
        Fixture f = await CreateFixtureAsync();
        Fixture other = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Cora", "Crosschurch");
        InvitationResponse invitation = await InviteAsync(f, person, NewEmail());

        using HttpResponseMessage revoke = await TrackerRequestAsync(other.Client, other.Cookie, other.ChurchId, HttpMethod.Post,
            $"/invitations/{invitation.Id}/revoke");
        using HttpResponseMessage list = await TrackerRequestAsync(other.Client, other.Cookie, other.ChurchId, HttpMethod.Get, "/invitations");

        await Assert.That(revoke.StatusCode).IsEqualTo(HttpStatusCode.NotFound);
        await Assert.That((await TrackerReadAsync<PagedResponse<InvitationResponse>>(list)).Items).IsEmpty();
        await Assert.That((await ListAsync(f, person.Id)).Single().Status).IsEqualTo(InvitationStatus.Pending);
    }

    [Test]
    [Arguments(ChurchMembershipRole.Leader, ChurchMembershipRole.Staff, ChurchMembershipRole.Staff)]
    [Arguments(ChurchMembershipRole.Staff, ChurchMembershipRole.Leader, ChurchMembershipRole.Staff)]
    public async Task AcceptInvitation_ExistingMember_RaisesRoleButNeverLowersIt(
        ChurchMembershipRole current, ChurchMembershipRole invited, ChurchMembershipRole expected)
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Mo", "Member");
        string email = NewEmail();
        ApplicationUser member = await CreateUserAsync(email);
        await InChurchAsync(f.ChurchId, async db =>
        {
            db.ChurchMemberships.Add(new ChurchMembership { UserId = member.Id, Role = current });
            await db.SaveChangesAsync();
        });
        await InviteAsync(f, person, email, invited);
        using HttpClient client = CreateClient();
        (_, string cookie) = await LoginAsync(client, member);

        using HttpResponseMessage response = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));

        await Assert.That((await ReadUserAsync(response)).CurrentChurch?.Role).IsEqualTo(expected);
        await InChurchAsync(f.ChurchId, async db =>
            await Assert.That((await db.ChurchMemberships.SingleAsync(m => m.UserId == member.Id)).Role).IsEqualTo(expected));
    }

    [Test]
    public async Task AcceptInvitation_PersonLinkedToAnotherAccount_ConflictAndNothingChanges()
    {
        Fixture f = await CreateFixtureAsync();
        ApplicationUser owner = await CreateUserAsync(NewEmail());
        Person person = await AddPersonAsync(f, "Lin", "Linked", userId: owner.Id);
        string email = NewEmail();
        InvitationResponse invitation = await InviteAsync(f, person, email);
        (HttpClient client, string cookie) = await SignUpAsync(email);

        using HttpResponseMessage response = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));

        await AssertProblemAsync(response, HttpStatusCode.Conflict, InvitationProblems.PersonLinkedType);
        await Assert.That((await ListAsync(f, person.Id)).Single(i => i.Id == invitation.Id).Status).IsEqualTo(InvitationStatus.Pending);
        await AssertNotMemberAsync(f.ChurchId, cookie, client);
        await InChurchAsync(f.ChurchId, async db =>
            await Assert.That((await db.People.SingleAsync(p => p.Id == person.Id)).UserId).IsEqualTo(owner.Id));
    }

    [Test]
    public async Task AcceptInvitation_AccountLinkedToAnotherPerson_ConflictAndNothingChanges()
    {
        Fixture f = await CreateFixtureAsync();
        string email = NewEmail();
        ApplicationUser account = await CreateUserAsync(email);
        Person already = await AddPersonAsync(f, "Al", "Already", userId: account.Id);
        Person person = await AddPersonAsync(f, "Al", "Again");
        await InviteAsync(f, person, email);
        using HttpClient client = CreateClient();
        (_, string cookie) = await LoginAsync(client, account);

        using HttpResponseMessage response = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(email)));

        await AssertProblemAsync(response, HttpStatusCode.Conflict, InvitationProblems.AccountLinkedType);
        await AssertNotMemberAsync(f.ChurchId, cookie, client);
        await InChurchAsync(f.ChurchId, async db =>
        {
            await Assert.That((await db.People.SingleAsync(p => p.Id == person.Id)).UserId).IsNull();
            await Assert.That((await db.People.SingleAsync(p => p.Id == already.Id)).UserId).IsEqualTo(account.Id);
        });
    }

    [Test]
    public async Task AcceptInvitation_NotSignedIn_Unauthorized()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Nia", "Nobody");
        string email = NewEmail();
        await InviteAsync(f, person, email);
        InvitationLink link = LinkIn(_outbox.Single(email));
        using HttpClient client = CreateClient();

        using HttpResponseMessage response = await client.PostAsJsonAsync("/api/invitations/accept",
            new InvitationLinkRequest(link.ChurchId, link.Token));

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Unauthorized);
    }

    [Test]
    public async Task PreviewInvitation_ValidLink_ShowsWhatTheEmailSaidWithoutSigningIn()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Pat", "Preview");
        string email = NewEmail();
        await InviteAsync(f, person, email, ChurchMembershipRole.Coordinator);
        InvitationLink link = LinkIn(_outbox.Single(email));
        using HttpClient client = CreateClient();

        using HttpResponseMessage response = await client.PostAsJsonAsync("/api/invitations/preview",
            new InvitationLinkRequest(link.ChurchId, link.Token));

        await Assert.That(await TrackerReadAsync<InvitationPreview>(response)).IsEqualTo(new InvitationPreview(
            await ChurchNameAsync(f.ChurchId), ChurchMembershipRole.Coordinator, email, InvitationStatus.Pending));
    }

    [Test]
    public async Task PreviewInvitation_TokenForAnotherChurch_NotFound()
    {
        Fixture f = await CreateFixtureAsync();
        Fixture other = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Wes", "Wrong");
        string email = NewEmail();
        await InviteAsync(f, person, email);
        InvitationLink link = LinkIn(_outbox.Single(email));
        using HttpClient client = CreateClient();

        using HttpResponseMessage response = await client.PostAsJsonAsync("/api/invitations/preview",
            new InvitationLinkRequest(other.ChurchId, link.Token));

        await AssertProblemAsync(response, HttpStatusCode.NotFound, InvitationProblems.NotFoundType);
    }

    [Test]
    [Arguments("not-a-token")]
    // A link mangled by a mail client can carry characters a token never has.
    [Arguments("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA*")]
    public async Task PreviewInvitation_MalformedToken_NotFound(string token)
    {
        Fixture f = await CreateFixtureAsync();
        using HttpClient client = CreateClient();

        using HttpResponseMessage response = await client.PostAsJsonAsync("/api/invitations/preview",
            new InvitationLinkRequest(f.ChurchId, token));

        await AssertProblemAsync(response, HttpStatusCode.NotFound, InvitationProblems.NotFoundType);
    }

    [Test]
    public async Task MergePerson_DuplicateHasPendingInvitation_RevokesIt()
    {
        Fixture f = await CreateFixtureAsync();
        Person survivor = await AddPersonAsync(f, "Dee", "Dupe");
        Person duplicate = await AddPersonAsync(f, "Dee", "Dupe");
        string email = NewEmail();
        await InviteAsync(f, duplicate, email);

        await MergeAsync(f, survivor, duplicate);

        await Assert.That((await ListAsync(f, duplicate.Id)).Single().Status).IsEqualTo(InvitationStatus.Revoked);
    }

    [Test]
    public async Task InvitePerson_EarlierInvitationExpired_KeepsItsRecordAsExpired()
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Eli", "Expired");
        InvitationResponse expired = await InviteAsync(f, person, NewEmail());
        Time.Advance(ChurchInvitation.Lifetime + TimeSpan.FromDays(1));
        (_, string cookie) = await LoginAsync(f.Client, f.Admin);
        Fixture later = f with { Cookie = cookie };

        InvitationResponse fresh = await InviteAsync(later, person, NewEmail());

        InvitationResponse[] history = await ListAsync(later, person.Id);
        InvitationResponse old = history.Single(i => i.Id == expired.Id);
        await Assert.That(old.Status).IsEqualTo(InvitationStatus.Expired);
        await Assert.That(old.RevokedAt).IsNull();
        await Assert.That(history.Single(i => i.Id == fresh.Id).Status).IsEqualTo(InvitationStatus.Pending);
    }

    [Test]
    [Arguments("""{ "email": "not-an-address", "role": "Leader" }""")]
    [Arguments("""{ "email": "", "role": "Leader" }""")]
    [Arguments("""{ "email": "valid@example.com", "role": 99 }""")]
    public async Task InvitePerson_InvalidRequest_BadRequestAndSendsNothing(string body)
    {
        Fixture f = await CreateFixtureAsync();
        Person person = await AddPersonAsync(f, "Val", "Invalid");
        using HttpRequestMessage request = new(HttpMethod.Post, $"/api/church/people/{person.Id}/invitations")
        {
            Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json")
        };
        request.Headers.Add(HeaderNames.Cookie, f.Cookie);
        request.Headers.Add("X-Sheaf-Church", f.ChurchId.ToString("D"));

        using HttpResponseMessage response = await f.Client.SendAsync(request);

        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.BadRequest).Because(await response.Content.ReadAsStringAsync());
        await Assert.That(_outbox.Messages).IsEmpty();
        await Assert.That(await ListAsync(f, person.Id)).IsEmpty();
    }

    [Test]
    public async Task PreviewInvitation_AfterAcceptingAndAfterExpiry_ShowsEachStatus()
    {
        Fixture f = await CreateFixtureAsync();
        Person accepted = await AddPersonAsync(f, "Ace", "Accepted");
        Person lapsed = await AddPersonAsync(f, "Lou", "Lapsed");
        string acceptedEmail = NewEmail();
        string lapsedEmail = NewEmail();
        await InviteAsync(f, accepted, acceptedEmail);
        await InviteAsync(f, lapsed, lapsedEmail);
        (HttpClient client, string cookie) = await SignUpAsync(acceptedEmail);
        using HttpResponseMessage accept = await AcceptAsync(client, cookie, LinkIn(_outbox.Single(acceptedEmail)));
        await Assert.That(accept.StatusCode).IsEqualTo(HttpStatusCode.OK);
        Time.Advance(ChurchInvitation.Lifetime);
        using HttpClient anonymous = CreateClient();

        InvitationPreview acceptedPreview = await PreviewAsync(anonymous, LinkIn(_outbox.Single(acceptedEmail)));
        InvitationPreview lapsedPreview = await PreviewAsync(anonymous, LinkIn(_outbox.Single(lapsedEmail)));

        await Assert.That(acceptedPreview.Status).IsEqualTo(InvitationStatus.Accepted);
        await Assert.That(lapsedPreview.Status).IsEqualTo(InvitationStatus.Expired);
    }

    private static async Task<InvitationPreview> PreviewAsync(HttpClient client, InvitationLink link)
    {
        using HttpResponseMessage response = await client.PostAsJsonAsync("/api/invitations/preview",
            new InvitationLinkRequest(link.ChurchId, link.Token));
        return await TrackerReadAsync<InvitationPreview>(response);
    }

    private sealed record Fixture(HttpClient Client, string Cookie, Guid ChurchId, ApplicationUser Admin);

    private sealed record InvitationLink(Guid ChurchId, string Token);

    private async Task<Fixture> CreateFixtureAsync(ChurchMembershipRole role = ChurchMembershipRole.Admin)
    {
        ApplicationUser admin = await CreateUserAsync();
        ChurchMembership membership = await AddMembershipAsync(admin, role);
        HttpClient client = CreateClient();
        (_, string cookie) = await LoginAsync(client, admin);
        return new Fixture(client, cookie, membership.ChurchId, admin);
    }

    private async Task<Person> AddPersonAsync(Fixture f, string first, string last, string? phone = null, string? userId = null)
    {
        Person person = new() { FirstName = first, LastName = last, Phone = phone, UserId = userId };
        await InChurchAsync(f.ChurchId, async db =>
        {
            db.People.Add(person);
            await db.SaveChangesAsync();
        });
        return person;
    }

    private static async Task<InvitationResponse> InviteAsync(
        Fixture f, Person person, string email, ChurchMembershipRole role = ChurchMembershipRole.Leader)
    {
        using HttpResponseMessage response = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Post,
            $"/people/{person.Id}/invitations", new InvitationRequest(email, role));
        return await TrackerReadAsync<InvitationResponse>(response);
    }

    private static async Task<InvitationResponse[]> ListAsync(Fixture f, Guid personId)
    {
        using HttpResponseMessage response = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Get,
            $"/invitations?personId={personId}");
        return (await TrackerReadAsync<PagedResponse<InvitationResponse>>(response)).Items;
    }

    /// <summary>Merges as an Admin who has just loaded both records, so their versions are current.</summary>
    private static async Task MergeAsync(Fixture f, Person survivor, Person duplicate)
    {
        Guid survivorVersion = (await GetPersonAsync(f, survivor.Id)).Version;
        Guid duplicateVersion = (await GetPersonAsync(f, duplicate.Id)).Version;
        using HttpResponseMessage response = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Post,
            $"/people/{survivor.Id}/merge", new PersonMergeRequest(duplicate.Id, duplicateVersion), survivorVersion);
        await TrackerReadAsync<PersonResponse>(response);
    }

    private static async Task<PersonResponse> GetPersonAsync(Fixture f, Guid personId)
    {
        using HttpResponseMessage response = await TrackerRequestAsync(f.Client, f.Cookie, f.ChurchId, HttpMethod.Get, $"/people/{personId}");
        return await TrackerReadAsync<PersonResponse>(response);
    }

    private static async Task<HttpResponseMessage> AcceptAsync(HttpClient client, string cookie, InvitationLink link)
    {
        using HttpRequestMessage request = new(HttpMethod.Post, "/api/invitations/accept")
        {
            Content = JsonContent.Create(new InvitationLinkRequest(link.ChurchId, link.Token))
        };
        request.Headers.Add(HeaderNames.Cookie, cookie);
        return await client.SendAsync(request);
    }

    /// <summary>A verified account with <paramref name="email"/> and no church, signed in.</summary>
    private async Task<(HttpClient Client, string Cookie)> SignUpAsync(string email)
    {
        ApplicationUser user = await CreateUserAsync(email);
        HttpClient client = CreateClient();
        (_, string cookie) = await LoginAsync(client, user);
        return (client, cookie);
    }

    private async Task<ApplicationUser> CreateUserAsync(string email)
    {
        ApplicationUser user = await CreateUserAsync();
        await InScopeAsync(async services =>
        {
            var users = services.GetRequiredService<Microsoft.AspNetCore.Identity.UserManager<ApplicationUser>>();
            ApplicationUser stored = await users.FindByIdAsync(user.Id) ?? throw new InvalidOperationException("Missing user.");
            await users.SetEmailAsync(stored, email);
            stored.EmailConfirmed = true;
            await users.SetUserNameAsync(stored, email);
            await users.UpdateAsync(stored);
        });
        return await UserAsync(email);
    }

    private async Task<ApplicationUser> UserAsync(string email)
    {
        ApplicationUser? user = null;
        await InScopeAsync(async services => user = await services
            .GetRequiredService<Microsoft.AspNetCore.Identity.UserManager<ApplicationUser>>().FindByEmailAsync(email));
        return user ?? throw new InvalidOperationException("Missing user.");
    }

    private async Task<string> ChurchNameAsync(Guid churchId)
    {
        string name = "";
        await InScopeAsync(async services => name = await services.GetRequiredService<ApplicationDbContext>()
            .Churches.Where(c => c.Id == churchId).Select(c => c.Name).SingleAsync());
        return name;
    }

    /// <summary>Asserts the account has no access to the church: a church request with its cookie is refused.</summary>
    private static async Task AssertNotMemberAsync(Guid churchId, string cookie, HttpClient client)
    {
        using HttpRequestMessage request = new(HttpMethod.Post, $"/api/auth/church/{churchId}");
        request.Headers.Add(HeaderNames.Cookie, cookie);
        using HttpResponseMessage response = await client.SendAsync(request);
        await Assert.That(response.StatusCode).IsEqualTo(HttpStatusCode.Forbidden);
    }

    private static async Task AssertProblemAsync(HttpResponseMessage response, HttpStatusCode status, string type)
    {
        string body = await response.Content.ReadAsStringAsync();
        await Assert.That(response.StatusCode).IsEqualTo(status).Because(body);
        ProblemDetails problem = await response.Content.ReadFromJsonAsync<ProblemDetails>()
            ?? throw new InvalidOperationException("Missing problem.");
        await Assert.That(problem.Type).IsEqualTo(type);
    }

    private static InvitationLink LinkIn(EmailMessage message)
    {
        Match match = LinkPattern().Match(message.Body);
        return match.Success
            ? new InvitationLink(Guid.Parse(match.Groups["church"].Value), match.Groups["token"].Value)
            : throw new InvalidOperationException("The email has no invitation link.");
    }

    private static string NewEmail() => $"{Guid.NewGuid():N}@example.com";

    /// <summary>Runs <see cref="Run"/> once, before the first command sent inside a transaction after it is set.</summary>
    private sealed class BeforeTransactionCommand : DbCommandInterceptor
    {
        public Func<Task>? Run { get; set; }

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(
            DbCommand command, CommandEventData eventData, InterceptionResult<DbDataReader> result,
            CancellationToken cancellationToken = default)
        {
            if (command.Transaction is not null && Run is { } run)
            {
                // Cleared first, so the commands the action sends don't run it again.
                Run = null;
                await run();
            }
            return result;
        }
    }

    /// <summary>Runs <see cref="Run"/> once, as the next save starts, after it is set.</summary>
    private sealed class BeforeSave : SaveChangesInterceptor
    {
        public Func<Task>? Run { get; set; }

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (Run is { } run)
            {
                // Cleared first, so the saves the action makes don't run it again.
                Run = null;
                await run();
            }
            return result;
        }
    }

    [GeneratedRegex(@"https://app\.example/sheaf/invitations/accept\?church=(?<church>[^#\s]+)#token=(?<token>\S+)")]
    private static partial Regex LinkPattern();
}
