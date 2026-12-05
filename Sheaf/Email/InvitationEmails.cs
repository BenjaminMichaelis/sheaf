using Microsoft.Extensions.Options;

using Sheaf.Data;

namespace Sheaf.Email;

/// <summary>Queues the email that carries an invitation link.</summary>
internal sealed class InvitationEmails(IEmailOutbox outbox, IOptions<EmailOptions> options)
{
    /// <summary>The web app page that accepts invitations; keep in step with the web app's route.</summary>
    internal const string AcceptPath = "invitations/accept";

    /// <summary>
    /// Sends the link. Only the church, the role, the inviter's name and the address go in it: nothing about the Person
    /// record is shown before the invitation is accepted. The token is in the fragment, which browsers never send to a
    /// server, so it stays out of request logs and Referer headers.
    /// </summary>
    public ValueTask SendAsync(
        ChurchInvitation invitation, string token, string churchName, string inviterName, CancellationToken cancellationToken)
    {
        Uri link = Link(invitation.ChurchId, token);
        string role = invitation.Role.ToString();
        string article = role[0] is 'A' or 'E' or 'I' or 'O' or 'U' ? "an" : "a";
        return outbox.EnqueueAsync(new EmailMessage(invitation.Email, $"You're invited to {churchName} on Sheaf",
            $"{inviterName} invited you to use Sheaf for {churchName} as {article} {role}.\n\n"
            + $"To accept, open this link and sign in, or create an account, with this email address ({invitation.Email}):\n\n"
            + $"{link}\n\n"
            + $"The link expires in {ChurchInvitation.Lifetime.Days} days and works once.\n\n"
            + "If you weren't expecting this, you can ignore this email."), cancellationToken);
    }

    internal Uri Link(Guid churchId, string token)
    {
        Uri webApp = options.Value.WebAppUrl
            ?? throw new InvalidOperationException("Email:WebAppUrl is validated at startup.");
        // A trailing slash keeps any path the web app is served under, e.g. https://example.org/sheaf/.
        Uri root = webApp.AbsoluteUri.EndsWith('/') ? webApp : new Uri(webApp.AbsoluteUri + "/");
        return new Uri(root, $"{AcceptPath}?church={churchId:D}#token={token}");
    }
}
