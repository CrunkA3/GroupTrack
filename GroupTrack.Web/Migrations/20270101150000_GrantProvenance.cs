using GroupTrack.Web.Data;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GroupTrack.Web.Migrations;

[DbContext(typeof(ApplicationDbContext))]
[Migration("20270101150000_GrantProvenance")]
public partial class GrantProvenance : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropIndex(name: "IX_EventAcls_EventId_UserId", table: "EventAcls");
        migrationBuilder.DropIndex(name: "IX_EventParticipants_EventRouteId_UserId", table: "EventParticipants");

        migrationBuilder.AddColumn<string>(name: "GrantedByUserId", table: "EventAcls", type: "nvarchar(450)", maxLength: 450, nullable: true);
        migrationBuilder.AddColumn<string>(name: "GrantedByUserId", table: "EventParticipants", type: "nvarchar(450)", maxLength: 450, nullable: true);

        migrationBuilder.CreateIndex(name: "IX_EventAcls_EventId_UserId", table: "EventAcls", columns: new[] { "EventId", "UserId" }, unique: true, filter: "[GrantedByUserId] IS NULL");
        migrationBuilder.CreateIndex(name: "IX_EventAcls_EventId_UserId_GrantedByUserId", table: "EventAcls", columns: new[] { "EventId", "UserId", "GrantedByUserId" }, unique: true, filter: "[GrantedByUserId] IS NOT NULL");
        migrationBuilder.CreateIndex(name: "IX_EventParticipants_EventRouteId_UserId", table: "EventParticipants", columns: new[] { "EventRouteId", "UserId" }, unique: true, filter: "[GrantedByUserId] IS NULL");
        migrationBuilder.CreateIndex(name: "IX_EventParticipants_EventRouteId_UserId_GrantedByUserId", table: "EventParticipants", columns: new[] { "EventRouteId", "UserId", "GrantedByUserId" }, unique: true, filter: "[GrantedByUserId] IS NOT NULL");
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            IF EXISTS (SELECT 1 FROM EventAcls GROUP BY EventId, UserId HAVING COUNT(*) > 1)
              OR EXISTS (SELECT 1 FROM EventParticipants GROUP BY EventRouteId, UserId HAVING COUNT(*) > 1)
                THROW 51001, 'Multiple independent grants must be resolved before reverting this migration.', 1;
            """);
        migrationBuilder.DropIndex(name: "IX_EventAcls_EventId_UserId", table: "EventAcls");
        migrationBuilder.DropIndex(name: "IX_EventAcls_EventId_UserId_GrantedByUserId", table: "EventAcls");
        migrationBuilder.DropIndex(name: "IX_EventParticipants_EventRouteId_UserId", table: "EventParticipants");
        migrationBuilder.DropIndex(name: "IX_EventParticipants_EventRouteId_UserId_GrantedByUserId", table: "EventParticipants");
        migrationBuilder.DropColumn(name: "GrantedByUserId", table: "EventAcls");
        migrationBuilder.DropColumn(name: "GrantedByUserId", table: "EventParticipants");
        migrationBuilder.CreateIndex(name: "IX_EventAcls_EventId_UserId", table: "EventAcls", columns: new[] { "EventId", "UserId" }, unique: true);
        migrationBuilder.CreateIndex(name: "IX_EventParticipants_EventRouteId_UserId", table: "EventParticipants", columns: new[] { "EventRouteId", "UserId" }, unique: true);
    }
}
