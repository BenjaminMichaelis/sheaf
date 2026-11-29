using Sheaf.Data;

namespace Sheaf.Services;

/// <summary>A resource whose <see cref="Version"/> is its entity tag: send it back in If-Match to update it.</summary>
public interface IVersioned
{
    Guid Version { get; }
}

/// <summary>One page of results, in a stable order. <see cref="NextOffset"/> is null on the last page.</summary>
public sealed record PagedResponse<T>(T[] Items, int? NextOffset);

/// <summary>Creates or updates a church-owned Person; account linking is not accepted.</summary>
public sealed record PersonRequest(string FirstName, string? LastName = null, string? Email = null, string? Phone = null, bool? IsActive = null);
/// <summary>
/// A Person's basic profile: name, contacts, and household. Leaders also get this for people who came to their groups'
/// meetings recently (see TrackerScope.VisiblePeople), so anything more sensitive added to Person later must not be
/// returned here when <paramref name="CanEdit"/> is false. <paramref name="HouseholdMembers"/> lists the other people in
/// the household by first name only. <paramref name="CanEdit"/> says whether the caller may change this profile.
/// <paramref name="MergedIntoId"/> is set when this record was merged into another person as a duplicate; such a
/// record is kept as history, inactive and read-only, and only Staff and Admins can still read it.
/// </summary>
public sealed record PersonResponse(Guid Id, string Name, string FirstName, string? LastName, string? Email, string? Phone, Guid? HouseholdId,
    string? HouseholdLabel, HouseholdMemberResponse[] HouseholdMembers, bool IsActive, bool CanEdit, Guid Version, Guid? MergedIntoId = null) : IVersioned;
/// <summary>Where a merged person's value for one field comes from.</summary>
public enum PersonMergeChoice
{
    /// <summary>The survivor's value, or the duplicate's when the survivor's is blank. First name keeps the survivor's.</summary>
    Merge = 0,
    /// <summary>The survivor's value, even when it is blank.</summary>
    Survivor = 1,
    /// <summary>The duplicate's value, even when it is blank.</summary>
    Duplicate = 2
}
/// <summary>
/// Where each field of the merged person comes from; omitted fields use <see cref="PersonMergeChoice.Merge"/>. A first
/// name is never blank, so for <see cref="FirstName"/> only <see cref="PersonMergeChoice.Duplicate"/> changes anything.
/// Values outside the enum are rejected with 400.
/// </summary>
public sealed record PersonMergeFields(
    PersonMergeChoice FirstName = PersonMergeChoice.Merge,
    PersonMergeChoice LastName = PersonMergeChoice.Merge,
    PersonMergeChoice Email = PersonMergeChoice.Merge,
    PersonMergeChoice Phone = PersonMergeChoice.Merge,
    PersonMergeChoice Household = PersonMergeChoice.Merge);
/// <summary>
/// Merges the duplicate at <paramref name="DuplicateId"/> into the survivor named by the route.
/// <paramref name="DuplicateVersion"/> is the duplicate's version as read, like If-Match is for the survivor.
/// </summary>
public sealed record PersonMergeRequest(Guid DuplicateId, Guid DuplicateVersion, PersonMergeFields? Fields = null);
/// <summary>Why two people were suggested as duplicates.</summary>
public enum DuplicateReason
{
    Name = 0,
    Email = 1,
    Phone = 2
}
/// <summary>One side of a suggested duplicate pair, with what Staff need to compare the two.</summary>
public sealed record DuplicatePersonResponse(Guid Id, string Name, string? Email, string? Phone, string? HouseholdLabel,
    bool HasAccount, DateTimeOffset CreatedAt);
/// <summary>
/// Two people who may be the same person. <paramref name="Person"/> is the earlier record, the suggested survivor;
/// <paramref name="Other"/> is the later one.
/// </summary>
public sealed record DuplicateCandidateResponse(DuplicatePersonResponse Person, DuplicatePersonResponse Other, DuplicateReason[] Reasons);
/// <summary>Marks two people as different, so the pair is no longer suggested as a duplicate.</summary>
public sealed record DuplicateDismissalRequest(Guid PersonId, Guid OtherPersonId);
/// <summary>
/// An active Person found by name: only enough to pick the right person, never profile details.
/// <paramref name="Groups"/> names the active groups they are in or lead today; it is null unless the caller manages
/// every group (Staff and Admins), because group membership can itself be sensitive.
/// </summary>
/// <param name="InHousehold">
/// Whether they are in a household, which a household's label alone can't say: a household whose first member has no
/// last name has none. Lets a household screen ask before moving someone out of theirs.
/// </param>
public sealed record PersonLookupResponse(Guid Id, string Name, string? HouseholdLabel, string[]? Groups, bool InHousehold);
/// <summary>A group type name. An omitted IsRetired keeps the current value.</summary>
public sealed record GroupTypeRequest(string Name, bool? IsRetired = null);
/// <summary>
/// A church-local group type. A retired type stays on groups that already have it but cannot be given to a group again.
/// </summary>
public sealed record GroupTypeResponse(Guid Id, string Name, bool IsRetired);
/// <summary>A group with a required name and starting instant, and optional type.</summary>
public sealed record GroupRequest(string Name, DateTimeOffset StartsAt, Guid? GroupTypeId = null);
/// <summary>A retained group and its lifecycle. Its version also changes when assignments are added or ended.</summary>
/// <param name="GroupTypeName">The current name of its type, retired or not; null when it has none.</param>
public sealed record GroupResponse(Guid Id, string Name, DateTimeOffset StartsAt, DateTimeOffset? EndsAt, Guid? GroupTypeId, string? GroupTypeName,
    Guid Version) : IVersioned;
/// <summary>A group in the groups list: its lifecycle, its type and who leads it now.</summary>
/// <param name="GroupTypeName">The current name of its type, retired or not; null when it has none.</param>
/// <param name="Leaders">Its current leaders by name, in name order; none unless the group is active.</param>
public sealed record GroupListItemResponse(Guid Id, string Name, DateTimeOffset StartsAt, DateTimeOffset? EndsAt, Guid? GroupTypeId,
    string? GroupTypeName, SessionPersonResponse[] Leaders, Guid Version) : IVersioned;
/// <summary>Adds a person who is not already in the group, in the role the route names, from <paramref name="StartsAt"/>.</summary>
public sealed record AssignmentRequest(Guid PersonId, DateTimeOffset StartsAt);
/// <summary>An instant for leaving a group or ending a group.</summary>
public sealed record EndRequest(DateTimeOffset EndsAt);
/// <summary>
/// Moves a person's current assignment to <paramref name="Role"/> from <paramref name="StartsAt"/>: the current
/// assignment ends then and a new one begins, so both intervals are kept.
/// </summary>
public sealed record RoleChangeRequest(GroupRole Role, DateTimeOffset StartsAt);
/// <summary>A retained interval in which a person, named by <paramref name="PersonName"/>, held one role in a group.</summary>
public sealed record AssignmentResponse(Guid Id, Guid PersonId, string PersonName, GroupRole Role, DateTimeOffset StartsAt, DateTimeOffset? EndsAt);
/// <summary>Household structure. Label may be omitted; an unspecified label preserves the existing label or defaults from the first submitted member's surname.</summary>
public sealed record HouseholdRequest(Guid[] MemberIds, string? Label = null);
/// <summary>A household with only member identifiers and first names.</summary>
public sealed record HouseholdResponse(Guid Id, string? Label, HouseholdMemberResponse[] Members, Guid Version) : IVersioned;
/// <summary>A household member's limited identity.</summary>
public sealed record HouseholdMemberResponse(Guid Id, string FirstName);
/// <summary>
/// Records a group meeting. <paramref name="PersonIds"/> are existing people who came; <paramref name="NewPeople"/> are
/// people to create and mark present in the same save. Possible duplicates (a similar name, another meeting that day)
/// are rejected with a confirmation problem unless <paramref name="Confirm"/> is true. <paramref name="Description"/> is an
/// optional note about the meeting, seen only by those who can see the group.
/// </summary>
public sealed record SessionRequest(DateOnly OccurredOn, Guid[]? PersonIds = null, PersonRequest[]? NewPeople = null, bool Confirm = false,
    string? Description = null);
/// <summary>
/// Replaces who came to a meeting and its description. <paramref name="PersonIds"/> is required: people left out are
/// taken off the list, which is kept as history, and an empty list takes everyone off. An omitted
/// <paramref name="Description"/> clears it.
/// </summary>
public sealed record AttendeesRequest(Guid[]? PersonIds, PersonRequest[]? NewPeople = null, bool Confirm = false, string? Description = null);
/// <summary>A person named on a meeting: who came, or a roster member who did not.</summary>
public sealed record SessionPersonResponse(Guid Id, string Name);
/// <summary>A meeting with its description, who came, and which roster members, as of that date, did not.</summary>
/// <param name="CanEdit">
/// Whether the caller may still correct the meeting: Staff always, a group's Leaders for
/// <see cref="AttendanceService.LeaderEditDays"/> days after it was recorded.
/// </param>
public sealed record SessionResponse(Guid Id, Guid GroupId, DateOnly OccurredOn, string? Description, SessionPersonResponse[] Attendees,
    SessionPersonResponse[] Absent, bool CanEdit, Guid Version) : IVersioned;
/// <summary>A meeting in a group's history.</summary>
public sealed record SessionSummaryResponse(Guid Id, DateOnly OccurredOn, int AttendeeCount, Guid Version) : IVersioned;
/// <summary>People who may already exist for the new person at <paramref name="Index"/> in the request (0 when creating one person).</summary>
public sealed record SimilarPeopleResponse(int Index, PersonLookupResponse[] Matches);
/// <summary>One interval in which a person held <paramref name="Role"/> in a group.</summary>
/// <param name="EndsAt">When the role ended or ends: its own end, or the group's if the group ended first.</param>
/// <param name="IsCurrent">Whether the role has started and not yet ended, so a role ending in future is still current.</param>
public sealed record PersonGroupResponse(Guid GroupId, string GroupName, GroupRole Role, DateTimeOffset StartsAt, DateTimeOffset? EndsAt, bool IsCurrent);
/// <summary>A meeting a person is marked as having come to.</summary>
public sealed record PersonAttendanceResponse(Guid SessionId, Guid GroupId, string GroupName, DateOnly OccurredOn);
/// <summary>One person marked present, by whom, and whether and by whom they were taken off the list.</summary>
public sealed record AttendanceRecordResponse(Guid SessionId, Guid GroupId, DateOnly OccurredOn, Guid PersonId, string PersonName,
    string? RecordedByUserId, DateTimeOffset RecordedAt, string? RemovedByUserId, DateTimeOffset? RemovedAt);
