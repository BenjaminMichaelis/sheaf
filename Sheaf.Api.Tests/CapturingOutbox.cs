using System.Collections.Concurrent;
using System.Text.RegularExpressions;

using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Primitives;

using Sheaf.Email;

namespace Sheaf.Api.Tests;

/// <summary>Stands in for the email outbox so tests can read what would have been sent.</summary>
internal sealed partial class CapturingOutbox : IEmailOutbox
{
    private readonly ConcurrentQueue<EmailMessage> _messages = new();

    public IReadOnlyList<EmailMessage> Messages => [.. _messages];

    public ValueTask EnqueueAsync(EmailMessage message, CancellationToken cancellationToken = default)
    {
        _messages.Enqueue(message);
        return ValueTask.CompletedTask;
    }

    public IReadOnlyList<EmailMessage> To(string email) =>
        [.. _messages.Where(message => string.Equals(message.To, email, StringComparison.OrdinalIgnoreCase))];

    public EmailMessage Single(string email) => To(email) is [var only]
        ? only
        : throw new InvalidOperationException($"Expected one email to {email}, found {To(email).Count}.");

    /// <summary>The six-digit code in the latest email to <paramref name="email"/>.</summary>
    public string LatestCode(string email) =>
        CodeIn(To(email)[^1]) ?? throw new InvalidOperationException($"The last email to {email} had no code.");

    /// <summary>The six-digit code in <paramref name="message"/>, or null when it has none.</summary>
    public static string? CodeIn(EmailMessage message) =>
        CodePattern().Match(message.Body) is { Success: true } match ? match.Value : null;

    /// <summary>The account and token in the reset link of the latest email to <paramref name="email"/>.</summary>
    public (string UserId, string Token) LatestResetLink(string email)
    {
        EmailMessage message = To(email)[^1];
        Uri link = new(LinkPattern().Match(message.Body) is { Success: true } match
            ? match.Value
            : throw new InvalidOperationException($"The last email to {email} had no link."));
        // Parsed the way a browser's URLSearchParams reads it, which turns an unencoded '+' into a space, so a link
        // that didn't encode the token fails here.
        Dictionary<string, StringValues> values = QueryHelpers.ParseQuery(link.Fragment.TrimStart('#'));
        return (values["user"].ToString(), values["token"].ToString());
    }

    [GeneratedRegex(@"\b\d{6}\b")]
    private static partial Regex CodePattern();

    [GeneratedRegex(@"https?://\S+")]
    private static partial Regex LinkPattern();
}
