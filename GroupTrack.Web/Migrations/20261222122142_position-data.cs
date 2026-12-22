using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GroupTrack.Web.Migrations;

/// <inheritdoc />
public partial class _20261222122142_positiondata : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.CreateTable(
            name: "PositionData",
            columns: table => new
            {
                Id = table.Column<Guid>(type: "uniqueidentifier", nullable: false),
                UserId = table.Column<string>(type: "nvarchar(450)", nullable: false),
                Date = table.Column<DateTimeOffset>(type: "datetimeoffset", nullable: false),
                Latitude = table.Column<double>(type: "float", nullable: false),
                Longitude = table.Column<double>(type: "float", nullable: false)
            },
            constraints: table =>
            {
                table.PrimaryKey("PK_PositionData", x => x.Id);
                table.ForeignKey(
                    name: "FK_PositionData_AspNetUsers_UserId",
                    column: x => x.UserId,
                    principalTable: "AspNetUsers",
                    principalColumn: "Id",
                    onDelete: ReferentialAction.Cascade);
            });

        migrationBuilder.CreateIndex(
            name: "IX_PositionData_UserId_Date",
            table: "PositionData",
            columns: new[] { "UserId", "Date" },
            unique: true);
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropTable(
            name: "PositionData");
    }
}
