namespace Sheaf.Services;

public enum TrackerFailure
{
    NotFound,
    Forbidden,
    InvalidInput,
    Conflict,
    /// <summary>The If-Match version is not the resource's current version.</summary>
    PreconditionFailed,
    /// <summary>A write that requires If-Match was sent without it.</summary>
    PreconditionRequired,
    /// <summary>
    /// The write looks like a mistake (a likely duplicate). Nothing was saved; the problem's extensions say why, and
    /// the client resends with <c>confirm: true</c> to save anyway.
    /// </summary>
    ConfirmationRequired,
    /// <summary>
    /// The church's stored time zone does not resolve on this server, for example after moving to a host with older
    /// time-zone data. No date rule can run until an Admin sets the zone again.
    /// </summary>
    TimeZoneUnavailable
}

/// <summary>
/// A tracker request the church's data refuses. <paramref name="type"/>, <paramref name="title"/> and
/// <paramref name="detail"/> replace the failure's generic ProblemDetails members when a client needs to tell cases apart
/// or the user needs a specific explanation.
/// </summary>
public sealed class TrackerException(
    TrackerFailure failure, IDictionary<string, object?>? extensions = null,
    string? type = null, string? title = null, string? detail = null) : Exception(title ?? failure.ToString())
{
    /// <summary>The ProblemDetails type of <see cref="TrackerFailure.ConfirmationRequired"/>, so clients can recognize it.</summary>
    public const string ConfirmationRequiredType = "urn:sheaf:problem:confirmation-required";

    public TrackerFailure Failure { get; } = failure;

    public string? Type { get; } = type ?? (failure == TrackerFailure.ConfirmationRequired ? ConfirmationRequiredType : null);

    public string? Title { get; } = title;

    public string? Detail { get; } = detail;

    /// <summary>Extra ProblemDetails members, such as the possible duplicates behind <see cref="TrackerFailure.ConfirmationRequired"/>.</summary>
    public IDictionary<string, object?>? Extensions { get; } = extensions;
}
