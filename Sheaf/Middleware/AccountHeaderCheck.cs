using System.Security.Claims;

using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Primitives;

namespace Sheaf.Middleware;

/// <summary>
/// Refuses a request that names, in <c>X-Sheaf-Account</c>, an account other than the one its cookie signs in. All
/// browser tabs share the cookie, so a tab can still show one account just after another tab signed in as someone else;
/// without this its requests would run as that other account. The header is optional: a request without it is only
/// checked as usual. It decides nothing else, so it grants no access.
/// </summary>
/// <remarks>
/// Runs after authentication. Endpoints open to anyone are left alone, because they act on what the request says rather
/// than on who is signed in.
/// </remarks>
internal sealed class AccountHeaderCheck(RequestDelegate next)
{
    internal const string AccountHeader = "X-Sheaf-Account";
    internal const string ConflictProblem = "tag:sheaf,2026:problems/account-header-conflict";

    public Task InvokeAsync(HttpContext context)
    {
        StringValues named = context.Request.Headers[AccountHeader];
        if (named.Count == 0
            || context.User.Identity?.IsAuthenticated != true
            || context.GetEndpoint()?.Metadata.GetMetadata<IAllowAnonymous>() is not null
            || (named.Count == 1
                && string.Equals(named[0], context.User.FindFirstValue(ClaimTypes.NameIdentifier), StringComparison.Ordinal)))
        {
            return next(context);
        }

        return Results.Problem(
            statusCode: StatusCodes.Status409Conflict,
            type: ConflictProblem,
            title: "A different account is signed in.",
            detail: "Another tab signed in as someone else, so this wasn't done. Reload the page to continue.")
            .ExecuteAsync(context);
    }
}
