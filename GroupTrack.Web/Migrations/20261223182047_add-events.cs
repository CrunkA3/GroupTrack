using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GroupTrack.Web.Migrations;

/// <inheritdoc />
public partial class _20261223182047_addevents : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "Events",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                Name = table.Column<string>(type: "nvarchar(max)", nullable: false),
                StartDate = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                EndDate = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_Events", x => x.Id);
            });

        migrationBuilder.CreateTable(
            name: "EventAcls",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                EventId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                UserId = table.Column<string>(type: "nvarchar(450)", nullable: false),
                AccessLevel = table.Column<int>(type: "int", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_EventAcls", x => x.Id);
                table.ForeignKey(
                    name: "FK_EventAcls_AspNetUsers_UserId",
                    column: x => x.UserId,
                    principalTable: "AspNetUsers",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Cascade);
                table.ForeignKey(
                    name: "FK_EventAcls_Events_EventId",
                    column: x => x.EventId,
                    principalTable: "Events",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateTable(
            name: "EventRoutes",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                Name = table.Column<string>(type: "nvarchar(450)", nullable: false),
                EventId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                StartDate = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                EndDate = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_EventRoutes", x => x.Id);
                table.ForeignKey(
                    name: "FK_EventRoutes_Events_EventId",
                    column: x => x.EventId,
                    principalTable: "Events",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateTable(
            name: "EventParticipants",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                EventRouteId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                UserId = table.Column<string>(type: "nvarchar(450)", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_EventParticipants", x => x.Id);
                table.ForeignKey(
                    name: "FK_EventParticipants_AspNetUsers_UserId",
                    column: x => x.UserId,
                    principalTable: "AspNetUsers",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Cascade);
                table.ForeignKey(
                    name: "FK_EventParticipants_EventRoutes_EventRouteId",
                    column: x => x.EventRouteId,
                    principalTable: "EventRoutes",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateTable(
            name: "EventRoutePoints",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                Sequene = table.Column<int>(type: "int", nullable: false),
                EventRouteId = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                Longitude = table.Column<float>(type: "real", nullable: false),
                Latitude = table.Column<float>(type: "real", nullable: false),
                Altitude = table.Column<float>(type: "real", nullable: true)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_EventRoutePoints", x => x.Id);
                table.ForeignKey(
                    name: "FK_EventRoutePoints_EventRoutes_EventRouteId",
                    column: x => x.EventRouteId,
                    principalTable: "EventRoutes",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateIndex(
            name: "IX_EventAcls_EventId_UserId",
            table: "EventAcls",
            columns: new[] { "EventId", "UserId" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "IX_EventAcls_UserId",
            table: "EventAcls",
            column: "UserId");

        migrationBuilder.CreateIndex(
            name: "IX_EventParticipants_EventRouteId_UserId",
            table: "EventParticipants",
            columns: new[] { "EventRouteId", "UserId" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "IX_EventParticipants_UserId",
            table: "EventParticipants",
            column: "UserId");

        migrationBuilder.CreateIndex(
            name: "IX_EventRoutePoints_EventRouteId_Sequene",
            table: "EventRoutePoints",
            columns: new[] { "EventRouteId", "Sequene" },
            unique: true);

        migrationBuilder.CreateIndex(
            name: "IX_EventRoutes_EventId_Name",
            table: "EventRoutes",
            columns: new[] { "EventId", "Name" },
            unique: true);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(
            name: "EventAcls");

        migrationBuilder.DropTable(
            name: "EventParticipants");

        migrationBuilder.DropTable(
            name: "EventRoutePoints");

        migrationBuilder.DropTable(
            name: "EventRoutes");

        migrationBuilder.DropTable(
            name: "Events");
    }
}
