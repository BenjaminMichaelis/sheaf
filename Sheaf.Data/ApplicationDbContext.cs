using Microsoft.AspNetCore.DataProtection.EntityFrameworkCore;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Query.SqlExpressions;
using Microsoft.EntityFrameworkCore.Storage.ValueConversion;

namespace Sheaf.Data;

public class ApplicationDbContext : IdentityDbContext<ApplicationUser>, Tenancy.ITenantContext, IDataProtectionKeyContext
{
    private readonly ICurrentChurch _currentChurch;

    public ApplicationDbContext(DbContextOptions<ApplicationDbContext> options)
        : this(options, new TenantContext())
    {
    }

    public ApplicationDbContext(
        DbContextOptions<ApplicationDbContext> options,
        ICurrentChurch currentChurch)
        : base(options)
    {
        _currentChurch = currentChurch;
    }

    public DbSet<Church> Churches => Set<Church>();

    public DbSet<ChurchMembership> ChurchMemberships => Set<ChurchMembership>();

    public DbSet<GroupType> GroupTypes => Set<GroupType>();

    public DbSet<Person> People => Set<Person>();

    public DbSet<Household> Households => Set<Household>();

    public DbSet<PersonDuplicateDismissal> PersonDuplicateDismissals => Set<PersonDuplicateDismissal>();

    public DbSet<Group> Groups => Set<Group>();

    public DbSet<GroupAssignment> GroupAssignments => Set<GroupAssignment>();

    public DbSet<GroupMeeting> GroupMeetings => Set<GroupMeeting>();

    public DbSet<Attendance> Attendances => Set<Attendance>();

    public DbSet<ChurchInvitation> ChurchInvitations => Set<ChurchInvitation>();

    public DbSet<ChurchIntegration> ChurchIntegrations => Set<ChurchIntegration>();

    public DbSet<IntegrationTenantLink> IntegrationTenantLinks => Set<IntegrationTenantLink>();

    public DbSet<DataProtectionKey> DataProtectionKeys => Set<DataProtectionKey>();

    public Guid ChurchIdOrThrow => _currentChurch.ChurchId
        ?? throw new InvalidOperationException("A church tenant is required for this query.");

    Guid Tenancy.ITenantContext.ChurchId => ChurchIdOrThrow;

    protected override void OnConfiguring(DbContextOptionsBuilder optionsBuilder)
    {
        if (optionsBuilder.Options.FindExtension<Tenancy.MultiTenancyExtension>() is null)
        {
            throw new InvalidOperationException(
                "ApplicationDbContext requires UseMultiTenancy. Configure production services with AddSheafDatabase.");
        }
    }

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);

        // Identity's email index isn't unique; RequireUniqueEmail only checks before saving, so two registrations racing
        // for one address could both be stored. The user name is the email, so existing data is already unique.
        builder.Entity<ApplicationUser>().HasIndex(user => user.NormalizedEmail).HasDatabaseName("EmailIndex")
            .IsUnique().HasFilter("[NormalizedEmail] IS NOT NULL");

        builder.Entity<ChurchMembership>(entity =>
        {
            entity.Property(membership => membership.Role).IsConcurrencyToken();
            entity.HasOne<Church>()
                .WithMany()
                .HasForeignKey(membership => membership.ChurchId)
                .OnDelete(DeleteBehavior.Restrict)
                .IsRequired();
            entity.HasOne<ApplicationUser>()
                .WithMany()
                .HasForeignKey(membership => membership.UserId)
                .OnDelete(DeleteBehavior.Restrict)
                .IsRequired();
        });

        builder.Entity<Church>().ToTable(table => table.HasCheckConstraint("CK_Churches_TimeZoneId", "TRIM([TimeZoneId]) <> ''"));

        builder.Entity<GroupType>(entity =>
        {
            entity.HasOne<Church>().WithMany().HasForeignKey(type => type.ChurchId)
                .OnDelete(DeleteBehavior.Restrict).IsRequired();
            entity.ToTable(table => table.HasCheckConstraint("CK_GroupTypes_Name", "TRIM([Name]) <> ''"));
        });

        // One definition of a person's name for C# and SQL. When its arguments can be translated, EF emits this SQL instead of
        // calling the method (https://learn.microsoft.com/ef/core/querying/user-defined-function-mapping#mapping-a-method-to-a-custom-sql).
        // CONCAT_WS ignores NULL arguments, so a person with no last name gets no trailing space
        // (https://learn.microsoft.com/sql/t-sql/functions/concat-ws-transact-sql). Its result can be longer than either column,
        // so, like EF's own CONCAT_WS translation of string.Join, it is typed nvarchar(max).
        builder.HasDbFunction(() => Person.FullName(string.Empty, null))
            .HasTranslation(args => new SqlFunctionExpression(
                "CONCAT_WS",
                [new SqlConstantExpression(" ", args[0].TypeMapping), args[0], args[1]],
                nullable: false,
                argumentsPropagateNullability: [false, false, false],
                typeof(string),
                args[0].TypeMapping?.WithStoreTypeAndSize("nvarchar(max)", null)));

        builder.Entity<Person>(entity =>
        {
            // Imports and direct inserts that omit CreatedAt still get a creation time.
            entity.Property(person => person.CreatedAt).HasDefaultValueSql("SYSDATETIMEOFFSET()");
            entity.HasOne<Church>().WithMany().HasForeignKey(person => person.ChurchId)
                .OnDelete(DeleteBehavior.Restrict).IsRequired();
            entity.HasOne<Household>().WithMany().HasForeignKey(person => person.HouseholdId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<ApplicationUser>().WithMany().HasForeignKey(person => person.UserId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.HasIndex(person => new { person.ChurchId, person.UserId }).IsUnique()
                .HasFilter("[UserId] IS NOT NULL");
            entity.HasOne<Person>().WithMany().HasForeignKey(person => person.MergedIntoId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.ToTable(table =>
            {
                table.HasCheckConstraint("CK_People_FirstName", "TRIM([FirstName]) <> ''");
                // A merged record has when it was merged and is never merged into itself; an unmerged one has neither.
                table.HasCheckConstraint("CK_People_Merged",
                    "([MergedIntoId] IS NULL AND [MergedAt] IS NULL AND [MergedByUserId] IS NULL) "
                    + "OR ([MergedIntoId] IS NOT NULL AND [MergedAt] IS NOT NULL AND [MergedIntoId] <> [Id])");
            });
        });
        builder.Entity<PersonDuplicateDismissal>(entity =>
        {
            entity.HasOne<Church>().WithMany().HasForeignKey(dismissal => dismissal.ChurchId)
                .OnDelete(DeleteBehavior.Restrict).IsRequired();
            entity.HasOne<Person>().WithMany().HasForeignKey(dismissal => dismissal.PersonId).OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<Person>().WithMany().HasForeignKey(dismissal => dismissal.OtherPersonId).OnDelete(DeleteBehavior.Restrict);
            entity.HasIndex(dismissal => new { dismissal.ChurchId, dismissal.PersonId, dismissal.OtherPersonId }).IsUnique();
            entity.ToTable(table => table.HasCheckConstraint("CK_PersonDuplicateDismissals_Pair", "[PersonId] <> [OtherPersonId]"));
        });
        builder.Entity<ChurchInvitation>(entity =>
        {
            entity.HasOne<Church>().WithMany().HasForeignKey(invitation => invitation.ChurchId)
                .OnDelete(DeleteBehavior.Restrict).IsRequired();
            entity.HasOne<Person>().WithMany().HasForeignKey(invitation => invitation.PersonId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.Property(invitation => invitation.TokenHash).IsFixedLength();
            entity.HasIndex(invitation => new { invitation.ChurchId, invitation.TokenHash }).IsUnique();
            // One open invitation per person, even when two Admins invite at once.
            entity.HasIndex(invitation => new { invitation.ChurchId, invitation.PersonId }).IsUnique()
                .HasFilter("[IsOpen] = CAST(1 AS bit)");
            entity.ToTable(table =>
            {
                table.HasCheckConstraint("CK_ChurchInvitations_Accepted",
                    "([AcceptedAt] IS NULL AND [AcceptedByUserId] IS NULL) OR ([AcceptedAt] IS NOT NULL AND [AcceptedByUserId] IS NOT NULL)");
                table.HasCheckConstraint("CK_ChurchInvitations_Revoked",
                    "([RevokedAt] IS NULL AND [RevokedByUserId] IS NULL) OR ([RevokedAt] IS NOT NULL AND [RevokedByUserId] IS NOT NULL)");
                // Accepted and revoked are final and exclusive, and neither leaves the invitation open.
                table.HasCheckConstraint("CK_ChurchInvitations_Closed",
                    "([AcceptedAt] IS NULL OR [RevokedAt] IS NULL) AND ([IsOpen] = CAST(0 AS bit) OR ([AcceptedAt] IS NULL AND [RevokedAt] IS NULL))");
                table.HasCheckConstraint("CK_ChurchInvitations_Expires", "[ExpiresAt] > [InvitedAt]");
            });
        });
        builder.Entity<Household>().HasOne<Church>().WithMany().HasForeignKey(household => household.ChurchId)
            .OnDelete(DeleteBehavior.Restrict).IsRequired();
        builder.Entity<Group>(entity =>
        {
            entity.HasOne<Church>().WithMany().HasForeignKey(group => group.ChurchId)
                .OnDelete(DeleteBehavior.Restrict).IsRequired();
            entity.HasOne<GroupType>().WithMany().HasForeignKey(group => group.GroupTypeId)
                .OnDelete(DeleteBehavior.Restrict);
            entity.ToTable(table =>
            {
                table.HasCheckConstraint("CK_Groups_Name", "TRIM([Name]) <> ''");
                table.HasCheckConstraint("CK_Groups_Dates", "[EndsAt] IS NULL OR [EndsAt] >= [StartsAt]");
            });
        });
        builder.Entity<GroupAssignment>(entity =>
        {
            entity.HasOne<Church>().WithMany().HasForeignKey(assignment => assignment.ChurchId)
                .OnDelete(DeleteBehavior.Restrict).IsRequired();
            entity.HasOne<Group>().WithMany().HasForeignKey(assignment => assignment.GroupId).OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<Person>().WithMany().HasForeignKey(assignment => assignment.PersonId).OnDelete(DeleteBehavior.Restrict);
            // At most one open assignment per person and group, even under concurrent writes. The service also rejects
            // overlapping intervals that are already closed.
            entity.HasIndex(assignment => new { assignment.ChurchId, assignment.GroupId, assignment.PersonId }).IsUnique()
                .HasFilter("[EndsAt] IS NULL");
            // Access checks ask which groups the caller's person is assigned to.
            entity.HasIndex(assignment => new { assignment.ChurchId, assignment.PersonId });
            entity.ToTable(table =>
            {
                table.HasCheckConstraint("CK_GroupAssignments_Dates", "[EndsAt] IS NULL OR [EndsAt] >= [StartsAt]");
                table.HasCheckConstraint("CK_GroupAssignments_Role", "[Role] IN (0, 1)");
            });
        });
        builder.Entity<GroupMeeting>(entity =>
        {
            entity.Property(meeting => meeting.RecordedAt).HasDefaultValueSql("SYSDATETIMEOFFSET()");
            entity.HasOne<Church>().WithMany().HasForeignKey(meeting => meeting.ChurchId)
                .OnDelete(DeleteBehavior.Restrict).IsRequired();
            entity.HasOne<Group>().WithMany().HasForeignKey(meeting => meeting.GroupId).OnDelete(DeleteBehavior.Restrict);
            // A group's meetings are listed newest first; more than one per date is allowed.
            entity.HasIndex(meeting => new { meeting.ChurchId, meeting.GroupId, meeting.OccurredOn });
        });
        builder.Entity<Attendance>(entity =>
        {
            entity.Property(attendance => attendance.RecordedAt).HasDefaultValueSql("SYSDATETIMEOFFSET()");
            entity.HasOne<Church>().WithMany().HasForeignKey(attendance => attendance.ChurchId)
                .OnDelete(DeleteBehavior.Restrict).IsRequired();
            entity.HasOne<GroupMeeting>().WithMany().HasForeignKey(attendance => attendance.MeetingId).OnDelete(DeleteBehavior.Restrict);
            entity.HasOne<Person>().WithMany().HasForeignKey(attendance => attendance.PersonId).OnDelete(DeleteBehavior.Restrict);
            // A person counts once per meeting; removed rows stay as history and do not count.
            entity.HasIndex(attendance => new { attendance.ChurchId, attendance.MeetingId, attendance.PersonId }).IsUnique()
                .HasFilter("[RemovedAt] IS NULL");
            // Profile visibility asks which sessions a person attended recently.
            entity.HasIndex(attendance => new { attendance.ChurchId, attendance.PersonId });
            entity.ToTable(table => table.HasCheckConstraint("CK_Attendances_Removed",
                "([RemovedAt] IS NULL AND [RemovedByUserId] IS NULL) OR ([RemovedAt] IS NOT NULL AND [RemovedAt] >= [RecordedAt])"));
        });

        builder.Entity<ChurchIntegration>(entity =>
        {
            entity.Property(integration => integration.Provider).HasConversion<string>().HasMaxLength(50);
            entity.HasOne<Church>().WithMany().HasForeignKey(integration => integration.ChurchId)
                .OnDelete(DeleteBehavior.Restrict).IsRequired();
            entity.HasIndex(integration => new { integration.ChurchId, integration.Provider }).IsUnique();
        });
        builder.Entity<IntegrationTenantLink>(entity =>
        {
            entity.Property(link => link.Provider).HasConversion<string>().HasMaxLength(50);
            entity.HasOne<Church>().WithMany().HasForeignKey(link => link.ChurchId)
                .OnDelete(DeleteBehavior.Restrict).IsRequired();
        });

        if (Database.ProviderName == "Microsoft.EntityFrameworkCore.Sqlite")
        {
            // SQLite does not have proper support for DateTimeOffset via Entity Framework Core, see the limitations
            // here: https://docs.microsoft.com/ef/core/providers/sqlite/limitations#query-limitations
            // To work around this, when the Sqlite database provider is used, all model properties of type DateTimeOffset
            // use the DateTimeOffsetToBinaryConverter
            // Based on: https://github.com/aspnet/EntityFrameworkCore/issues/10784#issuecomment-415769754
            // This only supports millisecond precision, but should be sufficient for most use cases.
            foreach (var entityType in builder.Model.GetEntityTypes())
            {
                var properties = entityType.ClrType
                    .GetProperties()
                    .Where(p => p.PropertyType == typeof(DateTimeOffset) || p.PropertyType == typeof(DateTimeOffset?));
                foreach (var property in properties)
                {
                    var propertyBuilder = builder
                        .Entity(entityType.Name)
                        .Property(property.Name)
                        .HasConversion<DateTimeOffsetToBinaryConverter>();
                }
            }

            builder.Entity<IdentityPasskeyData>().HasNoKey();
        }
    }
}
