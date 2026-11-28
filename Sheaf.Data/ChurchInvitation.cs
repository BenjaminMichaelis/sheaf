using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

using Sheaf.Data.Tenancy;

namespace Sheaf.Data;

/// <summary>
/// An Admin's invitation for whoever holds <see cref="Email"/> to use the church as <see cref="PersonId"/>, with
/// <see cref="Role"/>. Accepting it creates the account's membership (or raises its role) and links the account to the
/// Person in one save. The row is also the audit record: who invited, who accepted or revoked, and when. Only the
/// token's SHA-256 hash is stored, so a database read can't be turned into a working link.
/// </summary>
public sealed class ChurchInvitation : ITenanted
{
    /// <summary>How long an invitation can be accepted after it is sent.</summary>
    public static readonly TimeSpan Lifetime = TimeSpan.FromDays(7);

    [DatabaseGenerated(DatabaseGeneratedOption.None)]
    public Guid Id { get; private set; } = Guid.CreateVersion7();

    public Guid ChurchId { get; set; }

    public Guid PersonId { get; set; }

    /// <summary>The address the invitation was sent to, as the Admin entered it.</summary>
    [MaxLength(ApplicationUser.EmailMaxLength)]
    public required string Email { get; set; }

    /// <summary><see cref="Email"/> normalized like Identity's NormalizedEmail, which the accepting account must match.</summary>
    [MaxLength(ApplicationUser.EmailMaxLength)]
    public required string NormalizedEmail { get; set; }

    public ChurchMembershipRole Role { get; set; }

    /// <summary>The SHA-256 hash of the token in the emailed link.</summary>
    [MaxLength(32)]
    public required byte[] TokenHash { get; set; }

    public DateTimeOffset InvitedAt { get; set; }

    /// <summary>The Admin who sent it. Not a foreign key, so the audit trail survives the account being deleted.</summary>
    [MaxLength(450)]
    public required string InvitedByUserId { get; set; }

    public DateTimeOffset ExpiresAt { get; set; }

    public DateTimeOffset? AcceptedAt { get; set; }

    /// <summary>The account that accepted it. Not a foreign key, like <see cref="InvitedByUserId"/>.</summary>
    [MaxLength(450)]
    public string? AcceptedByUserId { get; set; }

    public DateTimeOffset? RevokedAt { get; set; }

    /// <summary>
    /// The account that revoked it: an Admin who revoked it or sent the Person a newer invitation, or one who merged the
    /// Person away. Not a foreign key, like <see cref="InvitedByUserId"/>.
    /// </summary>
    [MaxLength(450)]
    public string? RevokedByUserId { get; set; }

    /// <summary>
    /// True until the invitation is accepted, revoked, or replaced by a newer one for the same Person. A unique index on
    /// open invitations keeps each Person to one, and as a concurrency token it lets only one of two racing accepts or
    /// revokes win. It changes nothing else: an expired invitation stays open until it is replaced, but can't be accepted.
    /// </summary>
    [ConcurrencyCheck]
    public bool IsOpen { get; set; } = true;

    public InvitationStatus StatusAt(DateTimeOffset now) => this switch
    {
        { AcceptedAt: not null } => InvitationStatus.Accepted,
        { RevokedAt: not null } => InvitationStatus.Revoked,
        _ when now >= ExpiresAt => InvitationStatus.Expired,
        _ => InvitationStatus.Pending
    };

    /// <summary>
    /// Takes the invitation out of use: a pending one is revoked by <paramref name="userId"/>, while an expired one only
    /// stops being open, so its record still says it expired.
    /// </summary>
    public void Close(DateTimeOffset now, string userId)
    {
        if (StatusAt(now) == InvitationStatus.Pending)
        {
            RevokedAt = now;
            RevokedByUserId = userId;
        }
        IsOpen = false;
    }
}

public enum InvitationStatus
{
    Pending,
    Accepted,
    Expired,
    Revoked
}
