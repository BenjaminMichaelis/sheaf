using System.Collections.Concurrent;

using Sheaf.Email;

namespace Sheaf.Api.Tests;

/// <summary>Stands in for the email outbox so tests can read what would have been sent.</summary>
internal sealed class CapturingOutbox : IEmailOutbox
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
}
