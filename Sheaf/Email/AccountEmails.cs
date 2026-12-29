using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Options;

using MimeKit;

using Sheaf.Core.Authentication;
using Sheaf.Data;

namespace Sheaf.Email;

/// <summary>
/// Generates account codes and reset links and queues the emails that carry them. Every send is limited by
/// <see cref="EmailCooldown"/>.
/// </summary>
internal sealed class AccountEmails(
    UserManager<ApplicationUser> users, EmailCodeTokenProvider codes, IEmailOutbox outbox, EmailCooldown cooldown,
    IOptions<EmailOptions> emailOptions, IOptions<PasswordResetTokenProviderOptions> resetLinks)
{
    /// <summary>The web app page that reset links open; keep in step with the web app's route.</summary>
    internal const string ResetPasswordPath = "reset-password";

    private const string Expiry = "It expires in 10 minutes and works once.";
    private const string Ignore = "If you didn't ask for this, you can ignore this email.";

    /// <summary>
    /// Sends a sign-up code. <paramref name="passwordProven"/> is for a sign-in with the correct password: it has a
    /// larger daily allowance (<see cref="EmailCodeTokenProvider.MaxIssuedPerDayWithPassword"/>) and its own cooldown,
    /// so someone who uses up the anonymous allowance can't keep the owner from verifying.
    /// </summary>
    public async Task SendConfirmationCodeAsync(ApplicationUser user, bool passwordProven = false)
    {
        const string purpose = UserManager<ApplicationUser>.ConfirmEmailTokenPurpose;
        string key = passwordProven ? $"confirm-signin:{CooldownOwner(user)}" : $"confirm:{CooldownOwner(user)}";
        if (await TryStartAsync(user, key, purpose, passwordProven)
            && await codes.TryGenerateAsync(purpose, users, user, passwordProven) is { } code)
        {
            await outbox.EnqueueAsync(new EmailMessage(EmailOf(user), "Your Sheaf verification code",
                $"Your Sheaf verification code is {code}\n\n{Expiry}\n\n{Ignore}"));
        }
    }

    /// <summary>Tells the owner of an existing account that someone tried to register their address.</summary>
    public async Task SendAlreadyRegisteredAsync(ApplicationUser user)
    {
        if (cooldown.TryStart($"registered:{CooldownOwner(user)}"))
        {
            await outbox.EnqueueAsync(new EmailMessage(EmailOf(user), "You already have a Sheaf account",
                "Someone tried to create a Sheaf account with this email address, but you already have one.\n\n"
                + "Sign in instead, or use \"Forgot password\" if you don't remember your password.\n\n" + Ignore));
        }
    }

    /// <summary>
    /// Sends a password reset link. Only a per-account wait limits it, which doubles with each link up to
    /// <see cref="MaxResetLinkWait"/>. The link can't be guessed, so there are no guesses to count, and there is no daily
    /// cap for a stranger to use up, so asking for links can't lock the owner out (see
    /// <see cref="PasswordResetTokenProvider"/>). The wait stays under a link's lifetime, so the owner can always get a
    /// working one (older unverified accounts for one mailbox also wait for each other; see below). The token is in the
    /// fragment, which browsers never send to a server, so it stays out of request logs and Referer headers.
    /// </summary>
    public async Task SendPasswordResetLinkAsync(ApplicationUser user)
    {
        // A link only resets its own account, so the escalating wait is always the account's own; sharing it would let
        // someone who keeps asking for one account's links stop another's. Older unverified accounts for one mailbox also
        // share a plain minute between links. Verified ones don't: a stranger could have made any number of the others
        // and taken every minute, but only the mailbox's owner can verify one.
        string owner = CooldownOwner(user);
        string? mailboxKey = owner == user.Id || user.EmailConfirmed ? null : $"reset:{owner}";
        if (!cooldown.TryStartEscalating(ResetCooldownKey(user), MaxResetLinkWait, mailboxKey))
        {
            return;
        }

        string token = await users.GeneratePasswordResetTokenAsync(user);
        Uri link = emailOptions.Value.WebAppLink(
            $"{ResetPasswordPath}#user={Uri.EscapeDataString(user.Id)}&token={Uri.EscapeDataString(token)}");
        await outbox.EnqueueAsync(new EmailMessage(EmailOf(user), "Reset your Sheaf password",
            $"To choose a new Sheaf password, open this link:\n\n{link}\n\n"
            + $"It expires in {Describe(resetLinks.Value.TokenLifespan)} and stops working once your password changes.\n\n"
            + Ignore));
    }

    /// <summary>Lets the next reset link go out after a minute again, once the owner has reset their password.</summary>
    public void ResetLinkUsed(ApplicationUser user) => cooldown.Forget(ResetCooldownKey(user));

    /// <summary>The longest wait between reset links. Must stay under the links' lifetime.</summary>
    internal static readonly TimeSpan MaxResetLinkWait = TimeSpan.FromMinutes(30);

    private static string ResetCooldownKey(ApplicationUser user) => $"reset:{user.Id}";

    /// <summary>A link lifetime in words, such as "1 hour" or "90 minutes".</summary>
    internal static string Describe(TimeSpan lifetime) => lifetime.TotalMinutes % 60 == 0
        ? Plural((int)lifetime.TotalHours, "hour")
        : Plural((int)lifetime.TotalMinutes, "minute");

    private static string Plural(int count, string unit) => count == 1 ? $"1 {unit}" : $"{count} {unit}s";

    /// <summary>
    /// Sends a code to the new address, or, if another account already uses it, a notice instead. The caller is signed
    /// in and has just proven the password, so the code is password-proven.
    /// </summary>
    /// <remarks>
    /// Both cases issue a code the same way, which replaces the caller's outstanding email-change code and counts toward
    /// their daily allowance; only the email differs, and a code issued for a taken address is never sent. Otherwise
    /// the caller could tell a taken address from a free one by whether their earlier code still worked.
    /// </remarks>
    public async Task SendChangeEmailCodeAsync(ApplicationUser user, string newEmail, bool addressInUse)
    {
        // Keyed by address too, so fixing a typo in the new address isn't held back by the cooldown.
        string key = $"change:{user.Id}:{newEmail.ToUpperInvariant()}";
        string purpose = ChangeEmailPurpose(users, newEmail);
        if (!await TryStartAsync(user, key, purpose, passwordProven: true)
            || await codes.TryGenerateAsync(purpose, users, user, passwordProven: true) is not { } code)
        {
            return;
        }

        await outbox.EnqueueAsync(addressInUse
            ? new EmailMessage(newEmail, "This address already has a Sheaf account",
                "Someone tried to move a Sheaf account to this email address, but it already belongs to an account.\n\n"
                + Ignore)
            : new EmailMessage(newEmail, "Confirm your new Sheaf email address",
                $"Your Sheaf verification code is {code}\n\nEnter it to use this address to sign in. {Expiry}\n\n{Ignore}"));
    }

    /// <summary>Warns the old address after the sign-in email changes, so a takeover doesn't go unnoticed.</summary>
    public ValueTask SendEmailChangedAsync(string oldEmail) =>
        outbox.EnqueueAsync(new EmailMessage(oldEmail, "Your Sheaf sign-in email changed",
            "The email address used to sign in to your Sheaf account was just changed, and this address no longer works for it.\n\n"
            + "If you didn't make this change, contact your church's Sheaf administrator."));

    /// <summary>The token purpose for moving to <paramref name="newEmail"/>, normalized so capitalization doesn't matter.</summary>
    internal static string ChangeEmailPurpose(UserManager<ApplicationUser> users, string newEmail) =>
        UserManager<ApplicationUser>.GetChangeEmailTokenPurpose(users.NormalizeEmail(newEmail));

    private async Task<bool> TryStartAsync(ApplicationUser user, string cooldownKey, string purpose, bool passwordProven = false) =>
        await codes.CanIssueAsync(users, user, purpose, passwordProven) && cooldown.TryStart(cooldownKey);

    /// <summary>
    /// Whose one-minute cooldown <paramref name="user"/>'s mail counts toward: normally the account's own. Accounts from before
    /// addresses had to be bare (<see cref="BareEmailAddressAttribute"/>) can hold other forms of an address, such as
    /// <c>Ada &lt;ada@example.org&gt;</c>. Those share one cooldown per mailbox, so they can't multiply what it receives,
    /// but not the bare address's own, or asking for mail to one of them would use up its owner's.
    /// </summary>
    private static string CooldownOwner(ApplicationUser user)
    {
        string email = EmailOf(user);
        return MailboxAddress.TryParse(email, out MailboxAddress? mailbox)
            && !string.Equals(mailbox.Address, email, StringComparison.OrdinalIgnoreCase)
                ? $"mailbox:{mailbox.Address.ToUpperInvariant()}"
                : user.Id;
    }

    private static string EmailOf(ApplicationUser user) =>
        user.Email ?? throw new InvalidOperationException("Accounts always have an email address.");
}
