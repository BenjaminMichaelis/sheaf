using System.ComponentModel.DataAnnotations;

using MimeKit;

namespace Sheaf.Email;

/// <summary>
/// Accepts only a bare address such as <c>ada@example.org</c>: no display name (<c>Ada &lt;ada@example.org&gt;</c>),
/// comment or route. Use it alongside <see cref="EmailAddressAttribute"/> wherever an address will be emailed.
/// </summary>
/// <remarks>
/// <see cref="EmailAddressAttribute"/> only checks for one <c>@</c>, while the mail transport parses the address with
/// MimeKit, which delivers <c>Any text &lt;ada@example.org&gt;</c> to <c>ada@example.org</c>. Without this check every
/// such variant would be a different account email for one mailbox, so the per-account email limits would not limit
/// what that mailbox receives, and the variant's text would appear as the recipient's name. Parsing with the same
/// parser as the transport and requiring the parsed address to be the whole input closes that gap.
/// </remarks>
[AttributeUsage(AttributeTargets.Property | AttributeTargets.Parameter | AttributeTargets.Field)]
public sealed class BareEmailAddressAttribute : ValidationAttribute
{
    public override bool IsValid(object? value) => value switch
    {
        // [Required] reports a missing value.
        null => true,
        string text => IsBare(text.Trim()),
        _ => false
    };

    private static bool IsBare(string text) =>
        MailboxAddress.TryParse(ParserOptions.Default, text, out MailboxAddress? mailbox)
        && string.IsNullOrEmpty(mailbox.Name)
        && mailbox.Route.Count == 0
        && string.Equals(mailbox.Address, text, StringComparison.Ordinal);
}
