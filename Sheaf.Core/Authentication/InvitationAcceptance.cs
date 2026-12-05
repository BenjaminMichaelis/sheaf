using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

using Sheaf.Data;
using Sheaf.Data.Tenancy;

namespace Sheaf.Core.Authentication;

/// <summary>What an invitation link shows before it is accepted: only what the Admin's email already said.</summary>
public sealed record InvitationPreview(string ChurchName, ChurchMembershipRole Role, string Email, InvitationStatus Status);

public enum InvitationAcceptFailure
{
    None,
    /// <summary>No invitation in the church has this token.</summary>
    NotFound,
    /// <summary>The invitation expired, was revoked, or was accepted by another account; the result carries its status.</summary>
    NotPending,
    /// <summary>
    /// The invitation was pending, but can no longer grant what it says: its Person was made inactive, or the Admin who
    /// sent it is no longer an Admin. It stays pending; an Admin can revoke it or send a new one.
    /// </summary>
    NoLongerValid,
    /// <summary>The signed-in account's email isn't the address the invitation was sent to.</summary>
    EmailMismatch,
    /// <summary>The invitation's Person is linked to another account; an Admin has to decide what's right.</summary>
    PersonLinkedToAnotherAccount,
    /// <summary>The account is already linked to another Person in the church; an Admin has to decide what's right.</summary>
    AccountLinkedToAnotherPerson,
    /// <summary>
    /// Another change to the invitation, its Person, or the account's membership won a race, or this request already
    /// holds another church's changes; try again.
    /// </summary>
    Conflict
}

public sealed record InvitationAcceptResult(
    InvitationAcceptFailure Failure, ChurchSelection? Selection = null, InvitationStatus? Status = null);

/// <summary>
/// Reads and accepts invitation links. The person following a link usually isn't a member of the church yet, so this
/// selects the invitation's church for the request itself, the way <see cref="ChurchAccessService"/> does for a church
/// switch: the token, which only the invited address received, is what grants access to the one invitation it names.
/// </summary>
public interface IInvitationAcceptance
{
    /// <summary>Returns the invitation's church, role, address and status, or null if no invitation has this token.</summary>
    Task<InvitationPreview?> PreviewAsync(Guid churchId, string token, CancellationToken cancellationToken = default);

    /// <summary>
    /// Accepts the invitation as <paramref name="user"/>, whose email must be the invited address: in one save, creates
    /// the account's membership (or raises its role, never lowering it), links the account to the invitation's Person,
    /// and records the acceptance. On success the request's church is the invitation's, with the account's membership.
    /// Accepting again with the account that accepted it only selects the church.
    /// </summary>
    Task<InvitationAcceptResult> AcceptAsync(
        ApplicationUser user, Guid churchId, string token, CancellationToken cancellationToken = default);
}

internal sealed class InvitationAcceptance(
    ApplicationDbContext db,
    ICurrentChurch currentChurch,
    ITenantContextInitializer initializer,
    TimeProvider time) : IInvitationAcceptance
{
    public async Task<InvitationPreview?> PreviewAsync(Guid churchId, string token, CancellationToken cancellationToken = default)
    {
        if (churchId == Guid.Empty || !InvitationToken.TryHash(token, out byte[]? hash))
        {
            return null;
        }

        return await InChurchAsync(churchId, async () =>
        {
            DateTimeOffset now = time.GetUtcNow();
            var found = await db.ChurchInvitations.AsNoTracking()
                .Where(invitation => invitation.TokenHash == hash)
                .Join(db.Churches, invitation => invitation.ChurchId, church => church.Id,
                    (invitation, church) => new { Invitation = invitation, ChurchName = church.Name })
                .SingleOrDefaultAsync(cancellationToken);
            InvitationPreview? preview = found is null
                ? null
                : new(found.ChurchName, found.Invitation.Role, found.Invitation.Email, found.Invitation.StatusAt(now));
            return (preview, (Guid?)null);
        });
    }

    public async Task<InvitationAcceptResult> AcceptAsync(
        ApplicationUser user, Guid churchId, string token, CancellationToken cancellationToken = default)
    {
        if (churchId == Guid.Empty || !InvitationToken.TryHash(token, out byte[]? hash))
        {
            return new(InvitationAcceptFailure.NotFound);
        }
        if (db.ChangeTracker.Entries<ITenanted>().Any())
        {
            // Like a church switch with pending changes: nothing from another church may be saved under this one.
            return new(InvitationAcceptFailure.Conflict);
        }

        return await InChurchAsync(churchId, async () =>
        {
            InvitationAcceptResult result = await AcceptInChurchAsync(user, hash, cancellationToken);
            return (result, result.Selection?.MembershipId);
        });
    }

    private async Task<InvitationAcceptResult> AcceptInChurchAsync(
        ApplicationUser user, byte[] hash, CancellationToken cancellationToken)
    {
        DateTimeOffset now = time.GetUtcNow();
        ChurchInvitation? invitation = await db.ChurchInvitations
            .SingleOrDefaultAsync(found => found.TokenHash == hash, cancellationToken);
        if (invitation is null)
        {
            return new(InvitationAcceptFailure.NotFound);
        }

        InvitationStatus status = invitation.StatusAt(now);
        if (status == InvitationStatus.Accepted && invitation.AcceptedByUserId == user.Id)
        {
            // Following the link again, e.g. in another tab, only selects the church it already joined.
            return await MembershipOfAsync(user, cancellationToken) is { } existing
                ? new(InvitationAcceptFailure.None, Selection(existing), status)
                : new(InvitationAcceptFailure.NotPending, Status: status);
        }
        if (status != InvitationStatus.Pending)
        {
            return new(InvitationAcceptFailure.NotPending, Status: status);
        }
        if (user.NormalizedEmail is null || user.NormalizedEmail != invitation.NormalizedEmail)
        {
            return new(InvitationAcceptFailure.EmailMismatch, Status: status);
        }

        Person person = await db.People.SingleAsync(found => found.Id == invitation.PersonId, cancellationToken);
        if (person.MergedIntoId is not null)
        {
            // Merging revokes the duplicate's invitation in the same save, so this only guards older data.
            return new(InvitationAcceptFailure.NotPending, Status: InvitationStatus.Revoked);
        }
        if (!person.IsActive || !await InviterStillGrantsAsync(invitation, cancellationToken))
        {
            return new(InvitationAcceptFailure.NoLongerValid, Status: status);
        }
        if (person.UserId is not null && person.UserId != user.Id)
        {
            return new(InvitationAcceptFailure.PersonLinkedToAnotherAccount, Status: status);
        }
        if (await db.People.AnyAsync(other => other.UserId == user.Id && other.Id != person.Id, cancellationToken))
        {
            return new(InvitationAcceptFailure.AccountLinkedToAnotherPerson, Status: status);
        }

        ChurchMembership? membership = await MembershipOfAsync(user, cancellationToken);
        if (membership is null)
        {
            membership = new ChurchMembership { UserId = user.Id, Role = invitation.Role };
            db.ChurchMemberships.Add(membership);
        }
        else if (invitation.Role > membership.Role)
        {
            // A role change rotates the account's security stamp in this save (MembershipSecurityStampInterceptor).
            membership.Role = invitation.Role;
        }

        if (person.UserId is null)
        {
            person.UserId = user.Id;
            person.Version = Guid.NewGuid();
        }

        invitation.AcceptedAt = now;
        invitation.AcceptedByUserId = user.Id;
        invitation.IsOpen = false;

        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            // Also reached when the connection drops after a commit and the retry strategy saves again: the invitation is
            // no longer open. If the commit raised a role, it also rotated the security stamp, so the caller's cookie is
            // now stale: trying again gets 401 and the person signs in again, after which the link reaches the
            // already-accepted branch above.
            return new(InvitationAcceptFailure.Conflict, Status: status);
        }
        catch (DbUpdateException exception) when (exception.InnerException is SqlException { Number: 2601 or 2627 })
        {
            // 2601/2627: a unique index caught a concurrent membership or link for this account.
            return new(InvitationAcceptFailure.Conflict, Status: status);
        }

        return new(InvitationAcceptFailure.None, Selection(membership), InvitationStatus.Accepted);
    }

    /// <summary>
    /// Whether the Admin who sent the invitation could still send it: they are still an Admin (only Admins invite), with a
    /// role at least as high as the one it grants. A pending invitation can't hand out access its sender has since lost.
    /// </summary>
    private Task<bool> InviterStillGrantsAsync(ChurchInvitation invitation, CancellationToken cancellationToken) =>
        db.ChurchMemberships.AnyAsync(
            membership => membership.UserId == invitation.InvitedByUserId
                && membership.Role >= ChurchMembershipRole.Admin && membership.Role >= invitation.Role,
            cancellationToken);

    private Task<ChurchMembership?> MembershipOfAsync(ApplicationUser user, CancellationToken cancellationToken) =>
        db.ChurchMemberships.SingleOrDefaultAsync(membership => membership.UserId == user.Id, cancellationToken);

    private static ChurchSelection Selection(ChurchMembership membership) =>
        new(membership.ChurchId, membership.Id, membership.Role);

    /// <summary>
    /// Runs <paramref name="work"/> with <paramref name="churchId"/> as the request's church. Afterwards the request
    /// keeps that church with the membership the work returns, or, without one, goes back to the church it had.
    /// </summary>
    private async Task<T> InChurchAsync<T>(Guid churchId, Func<Task<(T Result, Guid? MembershipId)>> work)
    {
        if (db.ChangeTracker.Entries<ITenanted>().Any())
        {
            throw new InvalidOperationException("Invitations are read before anything in a church is tracked.");
        }

        Guid? previousChurchId = currentChurch.ChurchId;
        Guid? previousMembershipId = currentChurch.LeaderId;
        Guid? membershipId = null;
        try
        {
            InitializeTenantContext(churchId, null);
            (T result, membershipId) = await work();
            return result;
        }
        finally
        {
            if (membershipId is { } selected)
            {
                InitializeTenantContext(churchId, selected);
            }
            else
            {
                // Nothing was saved, so nothing tracked from this church may follow the request back to its own.
                foreach (var entry in db.ChangeTracker.Entries<ITenanted>().ToList())
                {
                    entry.State = EntityState.Detached;
                }
                InitializeTenantContext(previousChurchId, previousMembershipId);
            }
        }
    }

    private void InitializeTenantContext(Guid? churchId, Guid? membershipId)
    {
        // Audited tenant selection: an invitation's token selects its church only to read or accept that invitation,
        // and the request keeps the church only with the membership accepting it created or confirmed.
#pragma warning disable RS0030
        initializer.Initialize(churchId, membershipId);
#pragma warning restore RS0030
    }
}
