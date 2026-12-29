using System.Security.Claims;

using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Identity;

using Sheaf.Authentication;
using Sheaf.Authorization;
using Sheaf.Core.Authentication;
using Sheaf.Data;
using Sheaf.Email;

namespace Sheaf.Endpoints;

internal static class AuthEndpoints
{
    internal static IEndpointRouteBuilder MapAuthEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/auth").WithTags("Auth");

        group.MapPost("/login", async Task<Results<Ok<UserInfo>, UnauthorizedHttpResult, ProblemHttpResult>> (
            LoginRequest request, SignInManager<ApplicationUser> signInManager, UserManager<ApplicationUser> userManager,
            AccountEmails emails, ChurchSessions sessions, CancellationToken cancellationToken) =>
        {
            var user = await userManager.FindByEmailAsync(request.Email);
            if (user is null)
            {
                // A wrong password for an existing account costs a password hash, so spend the same here: otherwise
                // response time tells anyone which addresses have accounts.
                AccountEndpoints.HashLikeAPasswordCheck(userManager, request.Email, request.Password);
                return TypedResults.Unauthorized();
            }

            if (!user.EmailConfirmed)
            {
                // SignInManager reports "not allowed" before it checks the password, which would tell anyone that the
                // address has an unverified account. Check the password first, and only then say verification is needed.
                if (!await AccountEndpoints.CheckPasswordAsync(userManager, user, request.Password))
                {
                    return TypedResults.Unauthorized();
                }
                await emails.SendConfirmationCodeAsync(user, passwordProven: true);
                return TypedResults.Problem(
                    statusCode: StatusCodes.Status403Forbidden,
                    type: AccountEndpoints.EmailNotConfirmedProblem,
                    title: "Verify your email address.",
                    detail: "Enter the code we emailed you to finish signing in.");
            }

            if (await userManager.IsLockedOutAsync(user))
            {
                // SignInManager answers an account that is already locked out before checking the password. Without the
                // same hash an unknown address gets, an account locked on purpose would answer faster and show that it
                // exists. Checked before signing in, because the attempt that causes the lockout does check the password.
                AccountEndpoints.HashLikeAPasswordCheck(userManager, request.Email, request.Password);
                return TypedResults.Unauthorized();
            }

            var result = await signInManager.PasswordSignInAsync(
                user,
                request.Password,
                request.RememberMe ?? false,
                lockoutOnFailure: true);

            if (result.Succeeded)
            {
                return TypedResults.Ok(await sessions.UserInfoAsync(user, cancellationToken));
            }

            return TypedResults.Unauthorized();
        })
        .WithName("Login")
        .RequireRateLimiting(RequestSecurityExtensions.AuthRateLimitPolicy)
        .ProducesProblem(StatusCodes.Status403Forbidden)
        .Produces(StatusCodes.Status429TooManyRequests)
        .AllowAnonymous()
        .Produces<UserInfo>(StatusCodes.Status200OK)
        .Produces(StatusCodes.Status401Unauthorized);

        group.MapAccountEndpoints();

        group.MapPost("/logout", async (SignInManager<ApplicationUser> signInManager) =>
        {
            await signInManager.SignOutAsync();
            return Results.NoContent();
        })
        .RequireAuthorization(SheafPolicies.Authenticated)
        .WithName("Logout")
        .Produces(StatusCodes.Status204NoContent);

        group.MapPost("/church/{churchId}", async Task<Results<Ok<UserInfo>, ProblemHttpResult, UnauthorizedHttpResult>> (
            Guid churchId, ClaimsPrincipal user, SignInManager<ApplicationUser> signInManager,
            IChurchAccessService churchAccess, ChurchSessions sessions, CancellationToken cancellationToken) =>
        {
            if (!signInManager.IsSignedIn(user))
            {
                return TypedResults.Unauthorized();
            }

            ApplicationUser? verifiedUser = await signInManager.ValidateSecurityStampAsync(user);
            if (verifiedUser is null)
            {
                await signInManager.SignOutAsync();
                return TypedResults.Unauthorized();
            }

            ChurchSwitchResult result = await churchAccess.SwitchChurchAsync(verifiedUser, churchId, cancellationToken);
            if (result.Failure == ChurchSwitchFailure.TenantedEntitiesTracked)
            {
                return TypedResults.Problem(
                    statusCode: StatusCodes.Status409Conflict,
                    type: "tag:sheaf,2026:problems/church-switch-tracked",
                    title: "Church switch could not be completed.",
                    detail: "Complete or discard pending church changes before switching.");
            }

            if (result.Failure == ChurchSwitchFailure.ChurchNotAccessible || result.Selection is null)
            {
                return TypedResults.Problem(
                    statusCode: StatusCodes.Status403Forbidden,
                    type: "tag:sheaf,2026:problems/church-access-denied",
                    title: "Church access denied.");
            }

            return TypedResults.Ok(await sessions.SwitchToChurchAsync(verifiedUser, result.Selection, cancellationToken));
        })
        .RequireAuthorization(SheafPolicies.Authenticated)
        .WithMetadata(new ChurchSwitchEndpointMetadata())
        .WithName("SwitchChurch")
        .RequireRateLimiting(RequestSecurityExtensions.AuthRateLimitPolicy)
        .Produces(StatusCodes.Status429TooManyRequests)
        .WithSummary("Switches the active church for the authenticated account.")
        .Produces<UserInfo>(StatusCodes.Status200OK)
        .Produces(StatusCodes.Status401Unauthorized)
        .ProducesProblem(StatusCodes.Status403Forbidden)
        .ProducesProblem(StatusCodes.Status409Conflict);

        group.MapGet("/user", async (
            ClaimsPrincipal user, UserManager<ApplicationUser> userManager, ChurchSessions sessions,
            CancellationToken cancellationToken) =>
        {
            if (user.Identity?.IsAuthenticated != true)
            {
                return TypedResults.Ok(new UserInfo { IsAuthenticated = false });
            }

            var appUser = await userManager.GetUserAsync(user);

            return TypedResults.Ok(appUser is null
                ? new UserInfo { IsAuthenticated = false }
                : await sessions.UserInfoAsync(appUser, cancellationToken));
        })
        .WithName("GetCurrentUser")
        .AllowAnonymous()
        .WithSummary("Get the signed-in account, its churches and its current church selection.")
        .Produces<UserInfo>(StatusCodes.Status200OK);

        return app;
    }
}

/// <summary>Credentials for a fresh Identity sign-in.</summary>
public sealed record LoginRequest(string Email, string Password, bool? RememberMe = null);
/// <summary>The authenticated account and its available and currently selected church.</summary>
public sealed record UserInfo
{
    public string UserId { get; init; } = "";
    public string UserName { get; init; } = "";
    public string Email { get; init; } = "";
    public string FirstName { get; init; } = "";
    public string LastName { get; init; } = "";
    public bool IsAuthenticated { get; init; }
    public IReadOnlyList<ChurchInfo> Churches { get; init; } = [];
    public ChurchInfo? CurrentChurch { get; init; }
}
