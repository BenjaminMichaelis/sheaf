using System.ComponentModel.DataAnnotations;

using Microsoft.AspNetCore.Identity;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

using Sheaf.Authorization;
using Sheaf.Core.Authentication;
using Sheaf.Data;
using Sheaf.Email;

namespace Sheaf.Services;

/// <summary>Invites the person behind a Person record: the link goes to <paramref name="Email"/>, which need not be the Person's own.</summary>
public sealed record InvitationRequest(
    [Required(ErrorMessage = "Enter an email address."),
     EmailAddress(ErrorMessage = "Enter a valid email address."),
     BareEmailAddress(ErrorMessage = "Enter a valid email address."),
     StringLength(ApplicationUser.EmailMaxLength)] string Email,
    [EnumDataType(typeof(ChurchMembershipRole), ErrorMessage = "Choose a role.")] ChurchMembershipRole Role);

/// <summary>
/// An invitation and its audit record. <paramref name="InvitedByName"/> and <paramref name="RevokedByName"/> are null
/// when that account no longer exists. Only the address it was sent to can accept it, so that address is also who
/// accepted it.
/// </summary>
public sealed record InvitationResponse(
    Guid Id, Guid PersonId, string PersonName, string Email, ChurchMembershipRole Role, InvitationStatus Status,
    DateTimeOffset InvitedAt, string? InvitedByName, DateTimeOffset ExpiresAt,
    DateTimeOffset? AcceptedAt, DateTimeOffset? RevokedAt, string? RevokedByName);

/// <summary>The ProblemDetails types invitation endpoints answer with, so clients can tell the cases apart.</summary>
public static class InvitationProblems
{
    /// <summary>An Admin tried to invite someone with a role above their own.</summary>
    public const string RoleAboveOwnType = "tag:sheaf,2026:problems/invitation-role-above-own";
    /// <summary>The Person was merged into another record; invite that one instead.</summary>
    public const string PersonMergedType = "tag:sheaf,2026:problems/invitation-person-merged";
    /// <summary>The Person is inactive.</summary>
    public const string PersonInactiveType = "tag:sheaf,2026:problems/invitation-person-inactive";
    /// <summary>Only a pending invitation can be revoked.</summary>
    public const string NotPendingType = "tag:sheaf,2026:problems/invitation-not-pending";
    /// <summary>A concurrent change won; reload and retry.</summary>
    public const string ChangedType = "tag:sheaf,2026:problems/invitation-changed";
    /// <summary>No invitation in the church has the link's token.</summary>
    public const string NotFoundType = "tag:sheaf,2026:problems/invitation-not-found";
    /// <summary>
    /// The invitation expired, was revoked or used, or can no longer grant what it says (its Person was made inactive, or
    /// its sender is no longer an Admin); the problem's <c>invitationStatus</c> member has its status.
    /// </summary>
    public const string ClosedType = "tag:sheaf,2026:problems/invitation-closed";
    /// <summary>The signed-in account's email isn't the invited address.</summary>
    public const string EmailMismatchType = "tag:sheaf,2026:problems/invitation-email-mismatch";
    /// <summary>The invitation's Person belongs to another account.</summary>
    public const string PersonLinkedType = "tag:sheaf,2026:problems/invitation-person-linked";
    /// <summary>The account already belongs to another Person in the church.</summary>
    public const string AccountLinkedType = "tag:sheaf,2026:problems/invitation-account-linked";
}

public interface IInvitationService
{
    Task<InvitationResponse> InviteAsync(Guid personId, InvitationRequest request, CancellationToken ct);
    Task<PagedResponse<InvitationResponse>> ListAsync(Guid? personId, PageRequest page, CancellationToken ct);
    Task<InvitationResponse> RevokeAsync(Guid invitationId, CancellationToken ct);
}

/// <summary>Admins invite people to use the church, see every invitation's record, and revoke pending ones.</summary>
internal sealed class InvitationService(
    ApplicationDbContext db,
    ICurrentChurchActor actors,
    UserManager<ApplicationUser> users,
    InvitationEmails emails,
    TimeProvider time) : IInvitationService
{
    public async Task<InvitationResponse> InviteAsync(Guid personId, InvitationRequest request, CancellationToken ct)
    {
        ChurchActor actor = await ActorAsync(ct);
        // Only Admins can invite today, and Admin is the top role, so this never refuses anyone yet. It keeps the rule
        // (decision 3 of #184 Part B) true if a role above Admin, or invitation rights below it, are ever added.
        if (request.Role > actor.Role)
        {
            throw new TrackerException(TrackerFailure.Forbidden, type: InvitationProblems.RoleAboveOwnType,
                title: "You can't invite someone with a higher role than yours.",
                detail: $"Choose {actor.Role} or a lower role.");
        }

        DateTimeOffset now = time.GetUtcNow();
        string email = request.Email.Trim();
        string token = InvitationToken.Create(out byte[] hash);
        ChurchInvitation invitation = new()
        {
            PersonId = personId,
            Email = email,
            NormalizedEmail = users.NormalizeEmail(email),
            Role = request.Role,
            TokenHash = hash,
            InvitedAt = now,
            InvitedByUserId = actor.UserId,
            ExpiresAt = now + ChurchInvitation.Lifetime
        };

        // Closing the person's open invitation frees its slot in the one-open-invitation index before the new one takes
        // it; EF can't order writes by a filtered index, so these are two saves in one transaction. A retry after a commit
        // whose acknowledgement was lost finds the new invitation instead of sending a second
        // (https://learn.microsoft.com/ef/core/miscellaneous/connection-resiliency).
        await db.Database.CreateExecutionStrategy().ExecuteInTransactionAsync(
            async cancellation =>
            {
                // A retry starts again from what the database holds now.
                db.ChangeTracker.Clear();
                // Checked here, not before the transaction, so a merge that commits first is seen: the merge closes the
                // duplicate's open invitations, so one added after it would stay open on a record no one can accept.
                Person person = await RequireInvitableAsync(personId, cancellation);
                // A merge still in flight isn't seen by that read under read-committed snapshot (Azure SQL's default), and
                // writes no row this does. Changing the Person's version, which the merge checks and changes too, makes
                // whichever of the two saves second fail instead of both committing.
                person.Version = Guid.NewGuid();
                foreach (ChurchInvitation open in await db.ChurchInvitations.Where(i => i.PersonId == personId && i.IsOpen).ToArrayAsync(cancellation))
                    open.Close(now, actor.UserId);
                await SaveAsync(cancellation);
                db.ChurchInvitations.Add(invitation);
                await SaveAsync(cancellation);
            },
            cancellation => db.ChurchInvitations.AsNoTracking().AnyAsync(i => i.Id == invitation.Id, cancellation),
            ct);

        InvitationResponse response = await GetAsync(invitation.Id, ct);
        string churchName = await db.Churches.Where(c => c.Id == actor.ChurchId).Select(c => c.Name).SingleAsync(ct);
        await emails.SendAsync(invitation, token, churchName, response.InvitedByName ?? "An administrator", ct);
        return response;
    }

    public async Task<PagedResponse<InvitationResponse>> ListAsync(Guid? personId, PageRequest page, CancellationToken ct)
    {
        // The endpoint already requires an Admin; this refuses a caller without a church actor if the service is ever
        // called from somewhere else.
        await ActorAsync(ct);
        IQueryable<ChurchInvitation> invitations = db.ChurchInvitations.AsNoTracking();
        if (personId is { } id)
            invitations = invitations.Where(i => i.PersonId == id);
        var rows = await Project(invitations.OrderByDescending(i => i.InvitedAt).ThenByDescending(i => i.Id)).PageAsync(page, ct);
        DateTimeOffset now = time.GetUtcNow();
        return new([.. rows.Items.Select(row => row.ToResponse(now))], rows.NextOffset);
    }

    public async Task<InvitationResponse> RevokeAsync(Guid invitationId, CancellationToken ct)
    {
        ChurchActor actor = await ActorAsync(ct);
        ChurchInvitation invitation = await db.ChurchInvitations.SingleOrDefaultAsync(i => i.Id == invitationId, ct)
            ?? throw TrackerRules.Missing();
        DateTimeOffset now = time.GetUtcNow();
        InvitationStatus status = invitation.StatusAt(now);
        if (status != InvitationStatus.Pending)
        {
            throw new TrackerException(TrackerFailure.Conflict, type: InvitationProblems.NotPendingType,
                title: $"This invitation is already {status.ToString().ToLowerInvariant()}.",
                detail: "Only pending invitations can be revoked.");
        }

        invitation.Close(now, actor.UserId);
        await SaveAsync(ct);
        return await GetAsync(invitation.Id, ct);
    }

    /// <summary>Refuses a Person that is missing, merged into another record, or inactive.</summary>
    private async Task<Person> RequireInvitableAsync(Guid personId, CancellationToken ct)
    {
        Person person = await db.People.SingleOrDefaultAsync(p => p.Id == personId, ct) ?? throw TrackerRules.Missing();
        if (person.MergedIntoId is not null)
        {
            throw new TrackerException(TrackerFailure.Conflict, type: InvitationProblems.PersonMergedType,
                title: "This person was merged into another record.", detail: "Invite them from the record they were merged into.");
        }
        if (!person.IsActive)
        {
            throw new TrackerException(TrackerFailure.Conflict, type: InvitationProblems.PersonInactiveType,
                title: "This person is inactive.", detail: "Make them active before inviting them.");
        }
        return person;
    }

    private async Task<ChurchActor> ActorAsync(CancellationToken ct) =>
        await actors.GetAsync(ct) ?? throw TrackerRules.Denied();

    private async Task<InvitationResponse> GetAsync(Guid id, CancellationToken ct)
    {
        InvitationRow row = await Project(db.ChurchInvitations.AsNoTracking().Where(i => i.Id == id)).SingleAsync(ct);
        return row.ToResponse(time.GetUtcNow());
    }

    /// <summary>Saves, turning a lost race (a concurrent accept, revoke, merge or edit of the person, or a second invite for them) into 409.</summary>
    private async Task SaveAsync(CancellationToken ct)
    {
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (Exception exception) when (exception is DbUpdateConcurrencyException
            || exception is DbUpdateException { InnerException: SqlException { Number: 2601 or 2627 } })
        {
            throw new TrackerException(TrackerFailure.Conflict, type: InvitationProblems.ChangedType,
                title: "Someone else just changed this person's invitations.", detail: "Reload and try again.");
        }
    }

    private IQueryable<InvitationRow> Project(IQueryable<ChurchInvitation> invitations) =>
        from i in invitations
        join p in db.People on i.PersonId equals p.Id
        join inviter in db.Users on i.InvitedByUserId equals inviter.Id into inviters
        from inviter in inviters.DefaultIfEmpty()
        join revoker in db.Users on i.RevokedByUserId equals revoker.Id into revokers
        from revoker in revokers.DefaultIfEmpty()
        select new InvitationRow(i, Person.FullName(p.FirstName, p.LastName),
            inviter == null ? null : inviter.FirstName + " " + inviter.LastName,
            revoker == null ? null : revoker.FirstName + " " + revoker.LastName);

    private sealed record InvitationRow(ChurchInvitation Invitation, string PersonName, string? InvitedByName, string? RevokedByName)
    {
        public InvitationResponse ToResponse(DateTimeOffset now) => new(
            Invitation.Id, Invitation.PersonId, PersonName, Invitation.Email, Invitation.Role, Invitation.StatusAt(now),
            Invitation.InvitedAt, Name(InvitedByName), Invitation.ExpiresAt, Invitation.AcceptedAt, Invitation.RevokedAt,
            Name(RevokedByName));

        // Accounts made before names existed have blank ones.
        private static string? Name(string? name) => string.IsNullOrWhiteSpace(name) ? null : name.Trim();
    }
}
