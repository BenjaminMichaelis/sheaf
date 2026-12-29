using System.Collections.Concurrent;

using Sheaf.Core.Authentication;

namespace Sheaf.Email;

/// <summary>
/// Limits how often one address gets mail it didn't necessarily ask for, so the anonymous endpoints can't be used to
/// flood someone's inbox. In memory: the API runs as a single replica. Codes also have a daily cap per account and
/// purpose, stored with the code (<see cref="EmailCodeTokenProvider"/>), which survives restarts.
/// </summary>
internal sealed class EmailCooldown(TimeProvider time)
{
    internal static readonly TimeSpan Interval = TimeSpan.FromSeconds(60);
    private const int PruneThreshold = 10_000;
    private readonly ConcurrentDictionary<string, DateTimeOffset> _lastSent = new(StringComparer.Ordinal);
    private long _nextPrune;
    private long _nextEscalatingPrune;

    /// <summary>Records a send for <paramref name="key"/> and returns true, unless one was recorded less than a minute ago.</summary>
    public bool TryStart(string key)
    {
        DateTimeOffset now = time.GetUtcNow();
        if (PruneIsDue(ref _nextPrune, now) && _lastSent.Count > PruneThreshold)
        {
            foreach (KeyValuePair<string, DateTimeOffset> entry in _lastSent)
            {
                // Removes the entry only if it still holds the time read here, so a send recorded meanwhile stays.
                if (now - entry.Value >= Interval)
                {
                    _lastSent.TryRemove(entry);
                }
            }
        }

        while (true)
        {
            if (_lastSent.TryGetValue(key, out DateTimeOffset last))
            {
                if (now - last < Interval)
                {
                    return false;
                }
                if (_lastSent.TryUpdate(key, now, last))
                {
                    return true;
                }
            }
            else if (_lastSent.TryAdd(key, now))
            {
                return true;
            }
        }
    }

    /// <summary>
    /// Like <see cref="TryStart"/>, but each send doubles the wait before the next one, from a minute up to
    /// <paramref name="ceiling"/>. A day without a send, or <see cref="Forget"/>, starts it at a minute again. For mail
    /// with no other daily limit: someone requesting it over and over gets the owner a few dozen emails a day, not
    /// one a minute. With a <paramref name="sharedKey"/>, that key's <see cref="TryStart"/> must allow the send too. It is
    /// asked only once <paramref name="key"/>'s own wait is over, so refused sends don't use it up, and a send it
    /// refuses doesn't count toward <paramref name="key"/>'s wait.
    /// </summary>
    public bool TryStartEscalating(string key, TimeSpan ceiling, string? sharedKey = null)
    {
        DateTimeOffset now = time.GetUtcNow();
        if (PruneIsDue(ref _nextEscalatingPrune, now) && _escalating.Count > PruneThreshold)
        {
            foreach (KeyValuePair<string, Escalation> entry in _escalating)
            {
                if (now - entry.Value.Last >= QuietPeriod)
                {
                    _escalating.TryRemove(entry);
                }
            }
        }

        while (true)
        {
            bool sentBefore = _escalating.TryGetValue(key, out Escalation previous);
            TimeSpan sinceLast = now - previous.Last;
            if ((sentBefore && sinceLast < previous.Wait) || (sharedKey is not null && !TryStart(sharedKey)))
            {
                return false;
            }

            if (sentBefore)
            {
                TimeSpan wait = sinceLast >= QuietPeriod ? Interval : Min(previous.Wait * 2, ceiling);
                if (_escalating.TryUpdate(key, new Escalation(now, wait), previous))
                {
                    return true;
                }
            }
            else if (_escalating.TryAdd(key, new Escalation(now, Interval)))
            {
                return true;
            }
        }
    }

    /// <summary>Starts <paramref name="key"/>'s escalating wait over, once whatever it limited is no longer needed.</summary>
    public void Forget(string key) => _escalating.TryRemove(key, out _);

    /// <summary>How long without a send before an escalating wait starts at a minute again.</summary>
    internal static readonly TimeSpan QuietPeriod = TimeSpan.FromDays(1);

    private readonly ConcurrentDictionary<string, Escalation> _escalating = new(StringComparer.Ordinal);

    /// <summary>
    /// True for one caller each <see cref="Interval"/>. Pruning reads every entry and may find none old enough to drop,
    /// so doing it on each request would make a flood of requests cost more the longer it lasts.
    /// </summary>
    private static bool PruneIsDue(ref long next, DateTimeOffset now)
    {
        long due = Volatile.Read(ref next);
        return now.UtcTicks >= due
            && Interlocked.CompareExchange(ref next, now.UtcTicks + Interval.Ticks, due) == due;
    }

    private static TimeSpan Min(TimeSpan a, TimeSpan b) => a < b ? a : b;

    /// <summary>When <see cref="TryStartEscalating"/> last let a send through, and how long until the next may go.</summary>
    private readonly record struct Escalation(DateTimeOffset Last, TimeSpan Wait);
}
