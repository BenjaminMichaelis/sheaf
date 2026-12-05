using System.Security.Claims;

using Microsoft.AspNetCore.Identity;

using Sheaf.Core.Authentication;
using Sheaf.Data;
using Sheaf.Endpoints;

namespace Sheaf.Authentication;

/// <summary>
/// Describes the signed-in account with its churches and current church, and re-issues the session cookie when the
/// account or its church changes in this request. Endpoints use it instead of setting
/// <see cref="ChurchClaimsPrincipalFactory"/>'s state themselves; cookie validation (<see cref="ChurchCookieEvents"/>) is
/// the factory's only other writer.
/// </summary>
internal sealed class ChurchSessions(
    SignInManager<ApplicationUser> signInManager,
    ChurchClaimsPrincipalFactory principalFactory,
    IChurchAccessService churchAccess,
    ICurrentChurch currentChurch)
{
    /// <summary>The account, its churches, and the church this request acts in.</summary>
    public Task<UserInfo> UserInfoAsync(ApplicationUser user, CancellationToken cancellationToken) =>
        BuildUserInfoAsync(user, selection: null, cancellationToken);

    /// <summary>
    /// Moves the session to <paramref name="selection"/>, which the caller has just checked (a church switch, or an
    /// accepted invitation). The cookie carries the account's current security stamp, so a stamp rotated in this request
    /// doesn't end the session it re-issues. The endpoint needs <see cref="ChurchSwitchEndpointMetadata"/> so a switch it
    /// refuses doesn't renew the old cookie; a switch that succeeds signs in, and the cookie handler never renews over that.
    /// </summary>
    public async Task<UserInfo> SwitchToChurchAsync(ApplicationUser user, ChurchSelection selection, CancellationToken cancellationToken)
    {
        UserInfo info = await BuildUserInfoAsync(user, selection, cancellationToken);
        principalFactory.SwitchSelection = selection;
        try
        {
            await signInManager.RefreshSignInAsync(user);
        }
        finally
        {
            principalFactory.SwitchSelection = null;
        }

        return info;
    }

    /// <summary>
    /// Re-issues the cookie after the account itself changed (its email, say), keeping the church
    /// <paramref name="previous"/> was acting in if the account can still use it, as a cookie renewal would. The endpoint
    /// doesn't need <see cref="ChurchSwitchEndpointMetadata"/>: the cookie handler doesn't renew a cookie the request has
    /// already signed in.
    /// </summary>
    public async Task<UserInfo> RenewAsync(ApplicationUser user, ClaimsPrincipal previous, CancellationToken cancellationToken)
    {
        principalFactory.RenewalPrincipal = previous;
        try
        {
            await signInManager.RefreshSignInAsync(user);
        }
        finally
        {
            principalFactory.RenewalPrincipal = null;
        }

        return await UserInfoAsync(user, cancellationToken);
    }

    /// <summary>
    /// The account as <see cref="UserInfoAsync(ApplicationUser, CancellationToken)"/> describes it, but with
    /// <paramref name="selection"/>, when given, as the current church and role instead of the request's.
    /// </summary>
    private async Task<UserInfo> BuildUserInfoAsync(ApplicationUser user, ChurchSelection? selection, CancellationToken cancellationToken)
    {
        IReadOnlyList<ChurchInfo> churches = await churchAccess.GetChurchesForUserAsync(user, cancellationToken);
        Guid? currentChurchId = selection?.ChurchId ?? currentChurch.ChurchId;
        ChurchInfo? current = churches.SingleOrDefault(church => church.ChurchId == currentChurchId);
        if (current is not null && selection is not null)
        {
            current = current with { Role = selection.Role };
        }

        return new UserInfo
        {
            UserId = user.Id,
            UserName = user.UserName ?? "",
            Email = user.Email ?? "",
            FirstName = user.FirstName,
            LastName = user.LastName,
            IsAuthenticated = true,
            Churches = churches,
            CurrentChurch = current
        };
    }
}
