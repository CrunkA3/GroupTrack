using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GroupTrack.Web.Migrations;

/// <inheritdoc />
public partial class _20261228165331_datetimetimezoneinfo : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>(
            name: "EndDateTimeZoneId",
            table: "Events",
            type: "nvarchar(42)",
            maxLength: 42,
            nullable: false,
            defaultValue: "UTC");

        migrationBuilder.AddColumn<string>(
            name: "StartDateTimeZoneId",
            table: "Events",
            type: "nvarchar(42)",
            maxLength: 42,
            nullable: false,
            defaultValue: "UTC");

        migrationBuilder.AddColumn<string>(
            name: "EndDateTimeZoneId",
            table: "EventRoutes",
            type: "nvarchar(42)",
            maxLength: 42,
            nullable: false,
            defaultValue: "UTC");

        migrationBuilder.AddColumn<string>(
            name: "StartDateTimeZoneId",
            table: "EventRoutes",
            type: "nvarchar(42)",
            maxLength: 42,
            nullable: false,
            defaultValue: "UTC");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn(
            name: "EndDateTimeZoneId",
            table: "Events");

        migrationBuilder.DropColumn(
            name: "StartDateTimeZoneId",
            table: "Events");

        migrationBuilder.DropColumn(
            name: "EndDateTimeZoneId",
            table: "EventRoutes");

        migrationBuilder.DropColumn(
            name: "StartDateTimeZoneId",
            table: "EventRoutes");
    }
}
