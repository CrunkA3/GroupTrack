using GroupTrack.Web.API.Services;
using GroupTrack.Web.Data;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Metadata;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.EntityFrameworkCore.Migrations.Operations;
using Microsoft.Extensions.Logging.Abstractions;

namespace GroupTrack.Tests;

public class PositionSharingTests
{
    [Fact]
    public void SharingMigrationMatchesFriendModel()
    {
        var options = new DbContextOptionsBuilder<ApplicationDbContext>()
            .UseSqlServer("Server=localhost;Database=GroupTrack;Integrated Security=true;TrustServerCertificate=true")
            .Options;
        using var db = new ApplicationDbContext(options);
        Assert.Contains("20270102193000_ShareToday", db.Database.GetMigrations());
        var sql = db.GetService<IMigrator>().GenerateScript("20270101164143_friends", "20270102193000_ShareToday");
        Assert.Contains("ALTER TABLE [Friends] ADD [ShareToday] bit NOT NULL DEFAULT", sql);
        var snapshot = db.GetService<IMigrationsAssembly>().ModelSnapshot!.Model;
        var initialized = db.GetService<IModelRuntimeInitializer>().Initialize(snapshot, designTime: true);
        var current = db.GetService<IDesignTimeModel>().Model;
        var differences = db.GetService<IMigrationsModelDiffer>()
            .GetDifferences(initialized.GetRelationalModel(), current.GetRelationalModel());
        Assert.DoesNotContain(differences, d => d is ColumnOperation c && c.Table == "Friends");
    }

    [Fact]
    public async Task TodayOnlyIncludesOwnersWhoSharedWithTheViewerAndOnlyToday()
    {
        await WithDatabase(async factory =>
        {
            await using var db = factory.CreateDbContext();
            db.Users.AddRange(Users("viewer", "shared", "private", "reverse"));
            db.Friends.AddRange(
                new Friend { OwnerId = "shared", FriendId = "viewer", ShareToday = true },
                new Friend { OwnerId = "private", FriendId = "viewer" },
                new Friend { OwnerId = "viewer", FriendId = "reverse", ShareToday = true });
            var today = new DateTimeOffset(DateTime.UtcNow.Date, TimeSpan.Zero);
            db.PositionData.AddRange(
                Position("shared", today),
                Position("shared", today.AddTicks(-1)),
                Position("shared", today.AddDays(1)),
                Position("private", today),
                Position("reverse", today));
            await db.SaveChangesAsync();

            var positions = Service(db, factory);
            var tracks = (await positions.GetTodayAsync("viewer", TimeZoneInfo.Utc)).ToList();
            Assert.Equal(new[] { "shared", "viewer" }, tracks.Select(t => t.ItemId).Order().ToArray());
            Assert.Single(tracks.Single(t => t.ItemId == "shared").Positions);
            Assert.Empty(tracks.Single(t => t.ItemId == "viewer").Positions);

            var friends = new FriendService(factory);
            await friends.SetShareTodayAsync("shared", "viewer", false);
            Assert.DoesNotContain(await positions.GetTodayAsync("viewer", TimeZoneInfo.Utc), t => t.ItemId == "shared");
        });
    }

    [Fact]
    public async Task EventReturnsParticipantsAndTheirEventPositionsOnlyToViewers()
    {
        await WithDatabase(async factory =>
        {
            await using var db = factory.CreateDbContext();
            db.Users.AddRange(Users("viewer", "participant", "empty", "outsider"));
            var now = DateTimeOffset.UtcNow;
            var eventId = Guid.NewGuid();
            var routeId = Guid.NewGuid();
            db.Events.Add(new Event { Id = eventId, Name = "Event", StartDate = now.AddHours(-1), EndDate = now.AddHours(1), StartDateTimeZoneId = "UTC", EndDateTimeZoneId = "UTC" });
            db.EventRoutes.Add(new EventRoute { Id = routeId, EventId = eventId, Name = "Route", StartDate = now.AddHours(-1), EndDate = now.AddHours(1), StartDateTimeZoneId = "UTC", EndDateTimeZoneId = "UTC" });
            db.EventAcls.Add(new EventAcl { EventId = eventId, UserId = "viewer", AccessLevel = EventAccessLevel.Read });
            db.EventParticipants.AddRange(
                new EventParticipant { EventRouteId = routeId, UserId = "participant" },
                new EventParticipant { EventRouteId = routeId, UserId = "empty" });
            db.PositionData.AddRange(Position("participant", now), Position("participant", now.AddHours(-2)), Position("outsider", now));
            await db.SaveChangesAsync();

            var positions = Service(db, factory);
            var tracks = (await positions.GetPositionsAsync("viewer", eventId)).ToList();
            Assert.Equal(new[] { "empty", "participant", "viewer" }, tracks.Select(t => t.ItemId).Order().ToArray());
            Assert.Single(tracks.Single(t => t.ItemId == "participant").Positions);
            Assert.Empty(tracks.Single(t => t.ItemId == "empty").Positions);
            await Assert.ThrowsAsync<UnauthorizedAccessException>(() => positions.GetPositionsAsync("outsider", eventId));
        });
    }

    private static ApplicationUser[] Users(params string[] ids) =>
        ids.Select(id => new ApplicationUser { Id = id, UserName = id }).ToArray();

    private static PositionData Position(string id, DateTimeOffset time) =>
        new() { UserId = id, Date = time, Latitude = 47, Longitude = 11 };

    private static PositionService Service(ApplicationDbContext db, IDbContextFactory<ApplicationDbContext> factory) =>
        new(NullLogger<PositionService>.Instance, new EventService(NullLogger<EventService>.Instance, factory), db);

    private static async Task WithDatabase(Func<IDbContextFactory<ApplicationDbContext>, Task> test)
    {
        var connection = Environment.GetEnvironmentVariable("GROUPTRACK_TEST_SQL");
        if (string.IsNullOrEmpty(connection))
        {
            Assert.Skip("Set GROUPTRACK_TEST_SQL to a SQL Server connection string.");
            return;
        }

        var builder = new SqlConnectionStringBuilder(connection) { InitialCatalog = $"GroupTrackTest_{Guid.NewGuid():N}" };
        var factory = new TestFactory(new DbContextOptionsBuilder<ApplicationDbContext>()
            .UseSqlServer(builder.ConnectionString).Options);
        await using var db = factory.CreateDbContext();
        try
        {
            await db.Database.EnsureCreatedAsync();
            await test(factory);
        }
        finally
        {
            await db.Database.EnsureDeletedAsync();
        }
    }

    private sealed class TestFactory(DbContextOptions<ApplicationDbContext> options) : IDbContextFactory<ApplicationDbContext>
    {
        public ApplicationDbContext CreateDbContext() => new(options);
    }
}
