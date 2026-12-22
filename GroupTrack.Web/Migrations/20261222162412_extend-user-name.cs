using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GroupTrack.Web.Migrations;

/// <inheritdoc />
public partial class _20261222162412_extendusername : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>(
            name: "DisplayName",
            table: "AspNetUsers",
            type: "nvarchar(max)",
            nullable: false,
            defaultValue: "");

        migrationBuilder.AddColumn<string>(
            name: "ShortName",
            table: "AspNetUsers",
            type: "nvarchar(max)",
            nullable: false,
            defaultValue: "");
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn(
            name: "DisplayName",
            table: "AspNetUsers");

        migrationBuilder.DropColumn(
            name: "ShortName",
            table: "AspNetUsers");
    }
}
