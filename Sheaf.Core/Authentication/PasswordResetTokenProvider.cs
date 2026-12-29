using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

using Sheaf.Data;

namespace Sheaf.Core.Authentication;

/// <summary>
/// Password reset tokens for the link in the reset email: Identity's Data Protection token, bound to the account, the
/// reset purpose and the security stamp, under its own Data Protection purpose and lifetime.
/// </summary>
/// <remarks>
/// A reset link is the way out of a lockout, and anyone can ask for one, so it must not run out. Six-digit codes can be
/// guessed, which is why <see cref="EmailCodeTokenProvider"/> counts wrong guesses and caps how many codes an account
/// gets; but those counts are per account, so someone who knows the address could use them up and keep the owner
/// locked out. These tokens can't be guessed, so nothing needs counting: wrong tokens use nothing up, every link anyone
/// requests goes to the owner's inbox, and each stays valid until it expires or the password changes (resetting
/// replaces the security stamp, which voids every outstanding link).
/// This follows "Account confirmation and password recovery in ASP.NET Core", which uses a
/// <see cref="DataProtectorTokenProvider{TUser}"/> subclass with its own options to give one token type its own lifetime.
/// </remarks>
public sealed class PasswordResetTokenProvider(
    IDataProtectionProvider dataProtectionProvider,
    IOptions<PasswordResetTokenProviderOptions> options,
    ILogger<DataProtectorTokenProvider<ApplicationUser>> logger)
    : DataProtectorTokenProvider<ApplicationUser>(dataProtectionProvider, options, logger)
{
    public const string ProviderName = "SheafPasswordReset";
}

/// <summary>Options for <see cref="PasswordResetTokenProvider"/>: its own Data Protection purpose and a one-hour lifetime.</summary>
public sealed class PasswordResetTokenProviderOptions : DataProtectionTokenProviderOptions
{
    public static readonly TimeSpan Lifetime = TimeSpan.FromHours(1);

    public PasswordResetTokenProviderOptions()
    {
        Name = "Sheaf.Authentication.PasswordReset";
        TokenLifespan = Lifetime;
    }
}
