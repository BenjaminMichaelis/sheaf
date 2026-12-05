using System.Buffers;
using System.Buffers.Text;
using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;

namespace Sheaf.Core.Authentication;

/// <summary>
/// The secret in an invitation link: 32 random bytes, sent base64url-encoded and stored only as a SHA-256 hash. A plain
/// hash is enough because the token has 256 bits of entropy, so it can't be guessed or recovered from its hash.
/// </summary>
public static class InvitationToken
{
    private const int TokenBytes = 32;

    /// <summary>Unpadded base64url of <see cref="TokenBytes"/> bytes.</summary>
    private const int EncodedLength = 43;

    /// <summary>Creates a token for a link and the hash to store for it.</summary>
    public static string Create(out byte[] hash)
    {
        byte[] token = RandomNumberGenerator.GetBytes(TokenBytes);
        hash = SHA256.HashData(token);
        return Base64Url.EncodeToString(token);
    }

    /// <summary>Hashes a token from a link, or returns false if it can't be one this class created.</summary>
    public static bool TryHash(string? token, [NotNullWhen(true)] out byte[]? hash)
    {
        hash = null;
        // Checking the length first also bounds the buffer below by a constant, whatever the caller sent.
        if (token?.Length != EncodedLength)
        {
            return false;
        }

        // This overload reports invalid characters as a status; the TryDecodeFromChars overload throws for them.
        Span<byte> bytes = stackalloc byte[TokenBytes];
        if (Base64Url.DecodeFromChars(token, bytes, out _, out int written) != OperationStatus.Done || written != TokenBytes)
        {
            return false;
        }

        hash = SHA256.HashData(bytes);
        return true;
    }
}
