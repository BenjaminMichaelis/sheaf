using Sheaf.Core.Authentication;

namespace Sheaf.Core.Tests;

public class InvitationTokenTests
{
    [Test]
    public async Task TryHash_CreatedToken_MatchesTheStoredHash()
    {
        string token = InvitationToken.Create(out byte[] stored);

        bool hashed = InvitationToken.TryHash(token, out byte[]? hash);

        await Assert.That(hashed).IsTrue();
        await Assert.That(hash).IsEquivalentTo(stored);
    }

    [Test]
    public async Task TryHash_DifferentTokens_DifferentHashes()
    {
        InvitationToken.Create(out byte[] first);
        string second = InvitationToken.Create(out _);

        InvitationToken.TryHash(second, out byte[]? hash);

        await Assert.That(hash).IsNotEquivalentTo(first);
    }

    [Test]
    [Arguments(null)]
    [Arguments("")]
    [Arguments("too-short")]
    // 43 characters with one that base64url doesn't use.
    [Arguments("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA*")]
    // One character too long.
    [Arguments("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    public async Task TryHash_NotATokenThisClassCreates_ReturnsFalse(string? token)
    {
        bool hashed = InvitationToken.TryHash(token, out byte[]? hash);

        await Assert.That(hashed).IsFalse();
        await Assert.That(hash).IsNull();
    }
}
