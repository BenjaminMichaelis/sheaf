using Microsoft.Extensions.Time.Testing;

namespace Sheaf.Api.Tests;

/// <summary>Creates the fake clock API tests register as the app's <see cref="TimeProvider"/>.</summary>
internal static class TestClock
{
    /// <summary>
    /// A clock that tests advance explicitly. It starts at the current time rounded down to a whole second: cookie
    /// timestamps are stored to the second, and rows the database stamps itself (SYSDATETIMEOFFSET defaults) still use
    /// the real clock, so a fixed date in the past would put those rows in the test clock's future.
    /// </summary>
    /// <remarks>
    /// Timers and delays created through this clock fire only when a test calls <see cref="FakeTimeProvider.Advance"/>.
    /// That includes the HTTP resilience handler's retry delays and timeouts, which take their clock from DI: a test that
    /// makes an outgoing request fail transiently must advance the clock, or the retry waits forever.
    /// </remarks>
    public static FakeTimeProvider Create() =>
        new(DateTimeOffset.FromUnixTimeSeconds(DateTimeOffset.UtcNow.ToUnixTimeSeconds()));
}
