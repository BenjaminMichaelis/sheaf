using Microsoft.EntityFrameworkCore;

using Sheaf.Authorization;
using Sheaf.Data;

using static Sheaf.Services.TrackerRules;

namespace Sheaf.Services;

public interface IGroupService
{
    Task<PagedResponse<GroupTypeResponse>> GetTypesAsync(PageRequest page, CancellationToken ct);
    Task<GroupTypeResponse> GetTypeAsync(Guid id, CancellationToken ct);
    Task<GroupTypeResponse> CreateTypeAsync(GroupTypeRequest request, CancellationToken ct);
    Task<GroupTypeResponse> UpdateTypeAsync(Guid id, GroupTypeRequest request, CancellationToken ct);
    Task<PagedResponse<GroupListItemResponse>> GetGroupsAsync(PageRequest page, CancellationToken ct);
    Task<GroupResponse> GetGroupAsync(Guid id, CancellationToken ct);
    Task<GroupResponse> CreateGroupAsync(GroupRequest request, CancellationToken ct);
    Task<GroupResponse> UpdateGroupAsync(Guid id, Guid expectedVersion, GroupRequest request, CancellationToken ct);
    Task<GroupResponse> EndGroupAsync(Guid id, Guid expectedVersion, EndRequest request, CancellationToken ct);
}

public sealed class GroupService(ApplicationDbContext db, TrackerScope scope) : IGroupService
{
    private static GroupResponse Response(Group g, string? typeName) => new(g.Id, g.Name, g.StartsAt, g.EndsAt, g.GroupTypeId, typeName, g.Version);

    // Types are never deleted and a group's type is in its own church, so a group's type is always found.
    private async Task<GroupResponse> ResponseAsync(Group g, CancellationToken ct) => Response(g, g.GroupTypeId is { } typeId
        ? await db.GroupTypes.Where(t => t.Id == typeId).Select(t => t.Name).SingleAsync(ct)
        : null);

    public async Task<PagedResponse<GroupTypeResponse>> GetTypesAsync(PageRequest page, CancellationToken ct)
    {
        return await db.GroupTypes.OrderBy(t => t.Name).ThenBy(t => t.Id)
            .Select(t => new GroupTypeResponse(t.Id, t.Name, t.IsRetired)).PageAsync(page, ct);
    }

    public async Task<GroupTypeResponse> GetTypeAsync(Guid id, CancellationToken ct)
    {
        return await db.GroupTypes.Where(t => t.Id == id).Select(t => new GroupTypeResponse(t.Id, t.Name, t.IsRetired))
            .SingleOrDefaultAsync(ct) ?? throw Missing();
    }

    public async Task<GroupTypeResponse> CreateTypeAsync(GroupTypeRequest request, CancellationToken ct)
    {
        var type = new GroupType { Name = RequiredName(request.Name), IsRetired = request.IsRetired ?? false };
        db.GroupTypes.Add(type);
        await scope.SaveAsync(ct);
        return new(type.Id, type.Name, type.IsRetired);
    }

    public async Task<GroupTypeResponse> UpdateTypeAsync(Guid id, GroupTypeRequest request, CancellationToken ct)
    {
        var type = await db.GroupTypes.SingleOrDefaultAsync(t => t.Id == id, ct) ?? throw Missing();
        type.Name = RequiredName(request.Name);
        // An omitted IsRetired keeps the current value, so renaming never brings a retired type back by accident.
        type.IsRetired = request.IsRetired ?? type.IsRetired;
        await scope.SaveAsync(ct);
        return new(type.Id, type.Name, type.IsRetired);
    }

    public async Task<PagedResponse<GroupListItemResponse>> GetGroupsAsync(PageRequest page, CancellationToken ct)
    {
        var actor = await scope.ActorAsync(ct);
        // A left join keeps groups with no type, and reads each group's type name in the same query as the group.
        var groups = await scope.Groups(actor, GroupPermission.View)
            .LeftJoin(db.GroupTypes, g => g.GroupTypeId, t => (Guid?)t.Id,
                (g, t) => new { Group = g, TypeName = t == null ? null : t.Name })
            .OrderBy(x => x.Group.Name).ThenBy(x => x.Group.Id).PageAsync(page, ct);
        if (groups.Items.Length == 0)
            return new([], groups.NextOffset);
        var ids = groups.Items.Select(x => x.Group.Id).ToArray();
        var now = scope.Now;
        // Ending a group leaves its assignments open, so a leader is current only while the group is active too.
        var active = db.Groups.ActiveAt(now).Where(g => ids.Contains(g.Id)).Select(g => g.Id);
        var leaders = (await db.GroupAssignments.CurrentAt(now)
                .Where(a => active.Contains(a.GroupId) && a.Role == GroupRole.Leader)
                .Join(db.People, a => a.PersonId, p => p.Id, (a, p) => new { a.GroupId, Person = p })
                .OrderBy(x => x.Person.FirstName).ThenBy(x => x.Person.LastName).ThenBy(x => x.Person.Id)
                .Select(x => new
                {
                    x.GroupId,
                    Leader = new SessionPersonResponse(x.Person.Id, x.Person.FirstName + (x.Person.LastName == null ? string.Empty : " " + x.Person.LastName))
                })
                .ToArrayAsync(ct))
            .ToLookup(x => x.GroupId, x => x.Leader);
        return new(
            [.. groups.Items.Select(x => new GroupListItemResponse(x.Group.Id, x.Group.Name, x.Group.StartsAt, x.Group.EndsAt, x.Group.GroupTypeId,
                x.TypeName, [.. leaders[x.Group.Id]], x.Group.Version))],
            groups.NextOffset);
    }

    public async Task<GroupResponse> GetGroupAsync(Guid id, CancellationToken ct) => await ResponseAsync((await scope.GroupAsync(id, GroupPermission.View, ct)).Group, ct);

    /// <summary>Applies the request to the group and returns the name of the type it now has, if any.</summary>
    private async Task<string?> SetGroupAsync(Group group, GroupRequest request, CancellationToken ct)
    {
        group.Name = RequiredName(request.Name);
        if (request.StartsAt == default)
            throw Invalid();
        string? typeName = null;
        if (request.GroupTypeId is { } typeId)
        {
            // A type from another church is filtered out by tenancy, so it reads as not found rather than revealing it exists.
            var type = await db.GroupTypes.Where(t => t.Id == typeId).Select(t => new { t.Name, t.IsRetired }).SingleOrDefaultAsync(ct)
                ?? throw Missing();
            // A group keeps a type retired after it was given; only giving a retired type to a group is refused.
            if (type.IsRetired && group.GroupTypeId != typeId)
                throw Invalid();
            typeName = type.Name;
        }
        group.StartsAt = request.StartsAt;
        group.GroupTypeId = request.GroupTypeId;
        return typeName;
    }

    public async Task<GroupResponse> CreateGroupAsync(GroupRequest request, CancellationToken ct)
    {
        var group = new Group { Name = RequiredName(request.Name) };
        var typeName = await SetGroupAsync(group, request, ct);
        db.Groups.Add(group);
        await scope.SaveAsync(ct);
        return Response(group, typeName);
    }

    public async Task<GroupResponse> UpdateGroupAsync(Guid id, Guid expectedVersion, GroupRequest request, CancellationToken ct)
    {
        var (_, group) = await scope.GroupAsync(id, GroupPermission.View, ct);
        RequireVersion(group.Version, expectedVersion);
        if (group.EndsAt != null)
            throw Conflict();
        if (await db.GroupAssignments.AnyAsync(a => a.GroupId == id && a.StartsAt < request.StartsAt, ct))
            throw Invalid();
        var typeName = await SetGroupAsync(group, request, ct);
        group.Version = Guid.NewGuid();
        await scope.SaveAsync(ct, TrackerFailure.PreconditionFailed);
        return Response(group, typeName);
    }

    public async Task<GroupResponse> EndGroupAsync(Guid id, Guid expectedVersion, EndRequest request, CancellationToken ct)
    {
        var (_, group) = await scope.GroupAsync(id, GroupPermission.View, ct);
        RequireVersion(group.Version, expectedVersion);
        if (group.EndsAt != null)
            throw Conflict();
        if (request.EndsAt < group.StartsAt
            || await db.GroupAssignments.AnyAsync(a => a.GroupId == id && (a.StartsAt > request.EndsAt || a.EndsAt > request.EndsAt), ct))
            throw Invalid();
        group.EndsAt = request.EndsAt;
        group.Version = Guid.NewGuid();
        await scope.SaveAsync(ct, TrackerFailure.PreconditionFailed);
        return await ResponseAsync(group, ct);
    }
}
