using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Sheaf.Data.Migrations;

/// <inheritdoc />
public partial class _20261128210613_ChurchInvitations : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "ChurchInvitations",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                ChurchId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                PersonId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                Email = table.Column<string>(type: "nvarchar(256)", maxLength: 256, nullable: false),
                NormalizedEmail = table.Column<string>(type: "nvarchar(256)", maxLength: 256, nullable: false),
                Role = table.Column<int>(type: "int", nullable: false),
                TokenHash = table.Column<byte[]>(type: "binary(32)", fixedLength: true, maxLength: 32, nullable: false),
                InvitedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                InvitedByUserId = table.Column<string>(type: "nvarchar(450)", maxLength: 450, nullable: false),
                ExpiresAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                AcceptedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                AcceptedByUserId = table.Column<string>(type: "nvarchar(450)", maxLength: 450, nullable: true),
                RevokedAt = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: true),
                RevokedByUserId = table.Column<string>(type: "nvarchar(450)", maxLength: 450, nullable: true),
                IsOpen = table.Column<bool>(type: "bit", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_ChurchInvitations", x => new { x.ChurchId, x.Id });
                table.CheckConstraint("CK_ChurchInvitations_Accepted", "([AcceptedAt] IS NULL AND [AcceptedByUserId] IS NULL) OR ([AcceptedAt] IS NOT NULL AND [AcceptedByUserId] IS NOT NULL)");
                table.CheckConstraint("CK_ChurchInvitations_Closed", "([AcceptedAt] IS NULL OR [RevokedAt] IS NULL) AND ([IsOpen] = CAST(0 AS bit) OR ([AcceptedAt] IS NULL AND [RevokedAt] IS NULL))");
                table.CheckConstraint("CK_ChurchInvitations_Expires", "[ExpiresAt] > [InvitedAt]");
                table.CheckConstraint("CK_ChurchInvitations_Revoked", "([RevokedAt] IS NULL AND [RevokedByUserId] IS NULL) OR ([RevokedAt] IS NOT NULL AND [RevokedByUserId] IS NOT NULL)");
                table.ForeignKey(
                    name: "FK_ChurchInvitations_Churches_ChurchId",
                    column: x => x.ChurchId,
                    principalTable: "Churches",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Restrict);
                table.ForeignKey(
                    name: "FK_ChurchInvitations_People_ChurchId_PersonId",
                    columns: x => new { x.ChurchId, x.PersonId },
                    principalTable: "People",
                    principalColumns: new[] { "ChurchId", "Id" },
                    onDelete: ReferentialAction.Restrict);
            });

        migrationBuilder.CreateIndex(
            name: "IX_ChurchInvitations_ChurchId_PersonId",
            table: "ChurchInvitations",
            columns: new[] { "ChurchId", "PersonId" },
            unique: true,
            filter: "[IsOpen] = CAST(1 AS bit)");

        migrationBuilder.CreateIndex(
            name: "IX_ChurchInvitations_ChurchId_TokenHash",
            table: "ChurchInvitations",
            columns: new[] { "ChurchId", "TokenHash" },
            unique: true);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(
            name: "ChurchInvitations");
    }
}
