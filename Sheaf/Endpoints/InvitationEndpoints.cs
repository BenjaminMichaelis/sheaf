using System.ComponentModel.DataAnnotations;
using System.Diagnostics;
using System.Security.Claims;

using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Identity;

using Sheaf.Authentication;
using Sheaf.Authorization;
using Sheaf.Core.Authentication;
using Sheaf.Data;
using Sheaf.Services;

namespace Sheaf.Endpoints;

internal static class InvitationEndpoints
{
    internal static void MapInvitations(this IEndpointRouteBuilder app)
    {
        MapAdmin(app);
        MapLink(app);
    }

    private static void MapAdmin(IEndpointRouteBuilder app)
    {
        var admin = app.MapChurchGroup().RequirePermission(Permission.ManageMemberships).WithTags("Invitations")
            .AddEndpointFilter<TrackerEndpointFilter>();

        admin.MapPost("/people/{personId:guid}/invitations", async Task<Ok<InvitationResponse>> (
            Guid personId, InvitationRequest request, IInvitationService s, CancellationToken ct) =>
            // 200 rather than 201: an invitation has no URL of its own to name in Location (RFC 9110 15.3.2); it is read
            // through the list.
            TypedResults.Ok(await s.InviteAsync(personId, request, ct)))
            .WithName("InvitePerson")
            .WithSummary("Email a link that lets whoever holds the address use the church as this person, with a role up to the Admin's own; replaces the person's open invitation")
            .AdminProblems();
        admin.MapGet("/invitations", async Task<Ok<PagedResponse<InvitationResponse>>> (
            Guid? personId, int? offset, int? limit, IInvitationService s, CancellationToken ct) =>
            TypedResults.Ok(await s.ListAsync(personId, PageRequest.From(offset, limit), ct)))
            .WithName("GetInvitations")
            .WithSummary("List invitations, newest first, optionally for one person, with who sent, accepted or revoked each")
            .AdminProblems();
        admin.MapPost("/invitations/{invitationId:guid}/revoke", async Task<Ok<InvitationResponse>> (
            Guid invitationId, IInvitationService s, CancellationToken ct) =>
            TypedResults.Ok(await s.RevokeAsync(invitationId, ct)))
            .WithName("RevokeInvitation")
            .WithSummary("Revoke a pending invitation so its link no longer works")
            .AdminProblems();
    }

    private static void MapLink(IEndpointRouteBuilder app)
    {
        var link = app.MapGroup("/api/invitations").WithTags("Invitations")
            .RequireRateLimiting(RequestSecurityExtensions.AuthRateLimitPolicy);

        // POST, so the token travels in the body rather than a URL that request logs keep.
        link.MapPost("/preview", async Task<Results<Ok<InvitationPreview>, ProblemHttpResult>> (
            InvitationLinkRequest request, IInvitationAcceptance invitations, CancellationToken ct) =>
            await invitations.PreviewAsync(request.ChurchId, request.Token, ct) is { } preview
                ? TypedResults.Ok(preview)
                : NotFound())
            .AllowAnonymous()
            .WithName("PreviewInvitation")
            .WithSummary("Show an invitation link's church, role, address and status, before signing in")
            .LinkProblems();

        link.MapPost("/accept", async Task<Results<Ok<UserInfo>, ProblemHttpResult, UnauthorizedHttpResult>> (
            InvitationLinkRequest request, ClaimsPrincipal principal, SignInManager<ApplicationUser> signInManager,
            IInvitationAcceptance invitations, IChurchAccessService churchAccess, ICurrentChurch currentChurch,
            ChurchClaimsPrincipalFactory principalFactory, CancellationToken ct) =>
            {
                ApplicationUser? user = await signInManager.ValidateSecurityStampAsync(principal);
                if (user is null || !user.EmailConfirmed)
                {
                    await signInManager.SignOutAsync();
                    return TypedResults.Unauthorized();
                }

                InvitationAcceptResult result = await invitations.AcceptAsync(user, request.ChurchId, request.Token, ct);
                if (result.Selection is not { } selection)
                    return Problem(result);

                // Like a church switch: the session moves to the church just joined, with a cookie carrying the account's
                // security stamp, which a raised role rotated.
                return TypedResults.Ok(await AuthEndpoints.SignInToSelectionAsync(
                    user, selection, signInManager, principalFactory, churchAccess, currentChurch, ct));
            })
            .RequireAuthorization(SheafPolicies.Authenticated)
            .WithMetadata(new ChurchSwitchEndpointMetadata())
            .WithName("AcceptInvitation")
            .WithSummary("Accept an invitation as the signed-in account, whose email must be the invited address, and switch to its church")
            .LinkProblems()
            .Produces(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status409Conflict)
            .ProducesProblem(StatusCodes.Status410Gone);
    }

    private static ProblemHttpResult Problem(InvitationAcceptResult result) => result.Failure switch
    {
        InvitationAcceptFailure.NotPending or InvitationAcceptFailure.NoLongerValid => TypedResults.Problem(
            statusCode: StatusCodes.Status410Gone, type: InvitationProblems.ClosedType,
            title: (result.Failure, result.Status) switch
            {
                (InvitationAcceptFailure.NoLongerValid, _) => "This invitation is no longer valid.",
                (_, InvitationStatus.Expired) => "This invitation has expired.",
                (_, InvitationStatus.Revoked) => "This invitation was revoked.",
                _ => "This invitation was already used."
            },
            detail: "Ask your church's administrator to send a new one.",
            extensions: new Dictionary<string, object?> { ["invitationStatus"] = result.Status?.ToString() }),
        InvitationAcceptFailure.EmailMismatch => TypedResults.Problem(statusCode: StatusCodes.Status403Forbidden,
            type: InvitationProblems.EmailMismatchType, title: "This invitation is for a different email address.",
            detail: "Sign in with the address the invitation was sent to, or create an account with it."),
        InvitationAcceptFailure.PersonLinkedToAnotherAccount => TypedResults.Problem(statusCode: StatusCodes.Status409Conflict,
            type: InvitationProblems.PersonLinkedType, title: "This invitation can't be accepted with your account.",
            detail: "Your church's record for this invitation already belongs to another account. Ask your church's administrator to sort it out."),
        InvitationAcceptFailure.AccountLinkedToAnotherPerson => TypedResults.Problem(statusCode: StatusCodes.Status409Conflict,
            type: InvitationProblems.AccountLinkedType, title: "Your account already belongs to another record at this church.",
            detail: "Ask your church's administrator to sort it out."),
        InvitationAcceptFailure.Conflict => TypedResults.Problem(statusCode: StatusCodes.Status409Conflict,
            type: InvitationProblems.ChangedType, title: "Something changed while accepting.", detail: "Try again."),
        InvitationAcceptFailure.NotFound => NotFound(),
        _ => throw new UnreachableException($"Accepting failed without a known reason ({result.Failure}).")
    };

    private static ProblemHttpResult NotFound() => TypedResults.Problem(statusCode: StatusCodes.Status404NotFound,
        type: InvitationProblems.NotFoundType, title: "This invitation link isn't valid.",
        detail: "Check that you opened the whole link from the email.");

    private static RouteHandlerBuilder LinkProblems(this RouteHandlerBuilder builder) =>
        builder.ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .Produces(StatusCodes.Status429TooManyRequests);

    private static RouteHandlerBuilder AdminProblems(this RouteHandlerBuilder builder) =>
        builder.ProducesProblem(StatusCodes.Status400BadRequest)
            .ProducesProblem(StatusCodes.Status403Forbidden)
            .ProducesProblem(StatusCodes.Status404NotFound)
            .ProducesProblem(StatusCodes.Status409Conflict);
}

/// <summary>An invitation link's church and token, from the web app's accept page.</summary>
public sealed record InvitationLinkRequest(Guid ChurchId, [Required] string Token);
