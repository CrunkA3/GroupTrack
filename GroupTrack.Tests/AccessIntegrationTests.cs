using GroupTrack.Web.API.Services;
using GroupTrack.Web.Data;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace GroupTrack.Tests;

public class AccessIntegrationTests
{
    [Fact]
    public async Task RevokingFriendshipPreservesOtherSourcesAndRemovesParticipation()
    {
        await WithDatabase(async factory =>
        {
            await using var db = await factory.CreateDbContextAsync();
            var eventId = Guid.NewGuid();
            var routeId = Guid.NewGuid();
            db.Users.AddRange(Users("a", "b", "c"));
            db.Events.Add(NewEvent(eventId));
            db.EventRoutes.Add(new EventRoute { Id = routeId, EventId = eventId, Name = "Route", StartDate = DateTimeOffset.UtcNow, EndDate = DateTimeOffset.UtcNow, StartDateTimeZoneId = "UTC", EndDateTimeZoneId = "UTC" });
            db.EventAcls.AddRange(Grant(eventId, "a", "a", EventAccessLevel.Admin), Grant(eventId, "b", "b", EventAccessLevel.Admin));
            db.Friends.AddRange(Friendship("a", "c").Concat(Friendship("b", "c")));
            await db.SaveChangesAsync();

            var tx = new AccessTransaction(factory);
            var access = new EventAccessService(db, tx);
            var friends = new FriendService(db, tx);
            await access.SetAccessAsync("a", eventId, "c", EventAccessLevel.Write);
            await access.SetAccessAsync("b", eventId, "c", EventAccessLevel.Read);
            await access.AddParticipantAsync("a", routeId, "c");
            await access.AddParticipantAsync("b", routeId, "c");
            await friends.RemoveFriendAsync("a", "c");

            await using var verify = await factory.CreateDbContextAsync();
            Assert.Equal(EventAccessLevel.Read, await new EventAccessService(verify, tx).GetAccessAsync("c", eventId));
            Assert.Equal(new[] { "b" }, await verify.EventAcls.Where(a => a.UserId == "c").Select(a => a.GrantedByUserId).ToArrayAsync());
            Assert.Equal(new[] { "b" }, await verify.EventParticipants.Where(p => p.UserId == "c").Select(p => p.GrantedByUserId).ToArrayAsync());
            await friends.RemoveFriendAsync("b", "c");
            Assert.Equal(EventAccessLevel.None, await new EventAccessService(verify, tx).GetAccessAsync("c", eventId));
        });
    }

    [Fact]
    public async Task ConcurrentRevocationNeverLeavesAnEventWithoutAdmin()
    {
        await WithDatabase(async factory =>
        {
            await using var db = await factory.CreateDbContextAsync();
            var eventId = Guid.NewGuid();
            db.Users.AddRange(Users("a", "b"));
            db.Events.Add(NewEvent(eventId));
            db.EventAcls.AddRange(Grant(eventId, "a", "a", EventAccessLevel.Admin), Grant(eventId, "b", "b", EventAccessLevel.Admin));
            await db.SaveChangesAsync();
            var tx = new AccessTransaction(factory);
            var access = new EventAccessService(db, tx);
            async Task Attempt(string actor, string target)
            {
                try { await access.RemoveAccessAsync(actor, eventId, target); }
                catch (UnauthorizedAccessException) { }
                catch (InvalidOperationException) { }
            }
            await Task.WhenAll(Attempt("a", "b"), Attempt("b", "a"));
            await using var verify = await factory.CreateDbContextAsync();
            Assert.Equal(1, await verify.EventAcls.CountAsync(a => a.EventId == eventId && a.AccessLevel == EventAccessLevel.Admin));
        });
    }

    [Fact]
    public async Task AuthorizedCallbackRechecksPermissionAndRollsBackOnFailure()
    {
        await WithDatabase(async factory =>
        {
            await using var db = await factory.CreateDbContextAsync();
            var eventId = Guid.NewGuid();
            db.Users.AddRange(Users("a", "b"));
            db.Events.Add(NewEvent(eventId));
            db.EventAcls.AddRange(Grant(eventId, "a", "a", EventAccessLevel.Admin), Grant(eventId, "b", "a", EventAccessLevel.Write));
            await db.SaveChangesAsync();
            var access = new EventAccessService(db, new AccessTransaction(factory));
            await access.RemoveAccessAsync("a", eventId, "b");
            await Assert.ThrowsAsync<UnauthorizedAccessException>(() => access.ExecuteAuthorizedAsync("b", eventId, EventAccessLevel.Write, async context =>
            {
                var entity = await context.Events.SingleAsync(e => e.Id == eventId);
                entity.Name = "Unexpected";
            }));
            await using var verify = await factory.CreateDbContextAsync();
            Assert.Equal("Event", (await verify.Events.SingleAsync()).Name);
        });
    }

    [Fact]
    public async Task DemotionCannotRemoveLastDirectAdminEvenWithShareAllAdmin()
    {
        await WithDatabase(async factory =>
        {
            await using var db = await factory.CreateDbContextAsync();
            var eventId = Guid.NewGuid();
            db.Users.AddRange(Users("a", "b"));
            db.Events.Add(NewEvent(eventId));
            db.EventAcls.Add(Grant(eventId, "b", "a", EventAccessLevel.Admin));
            db.Friends.AddRange(new Friend { OwnerId = "a", FriendId = "b" }, new Friend { OwnerId = "b", FriendId = "a", ShareAllAccessLevel = EventAccessLevel.Admin });
            await db.SaveChangesAsync();
            var access = new EventAccessService(db, new AccessTransaction(factory));
            await Assert.ThrowsAsync<InvalidOperationException>(() => access.SetAccessAsync("a", eventId, "b", EventAccessLevel.Read));
            await using var verify = await factory.CreateDbContextAsync();
            Assert.Equal(EventAccessLevel.Admin, (await verify.EventAcls.SingleAsync()).AccessLevel);
        });
    }

    [Fact]
    public async Task LegacyGrantRequiresExplicitResolutionOnlyForAffectedFriendship()
    {
        await WithDatabase(async factory =>
        {
            await using var db = await factory.CreateDbContextAsync();
            var eventId = Guid.NewGuid();
            db.Users.AddRange(Users("a", "b", "c", "d"));
            db.Events.Add(NewEvent(eventId));
            db.EventAcls.AddRange(Grant(eventId, "a", "a", EventAccessLevel.Admin),
                new EventAcl { EventId = eventId, UserId = "b", AccessLevel = EventAccessLevel.Read });
            db.Friends.AddRange(Friendship("a", "b").Concat(Friendship("c", "d")));
            await db.SaveChangesAsync();
            var tx = new AccessTransaction(factory);
            var friends = new FriendService(db, tx);
            var access = new EventAccessService(db, tx);
            await friends.RemoveFriendAsync("c", "d");
            await Assert.ThrowsAsync<InvalidOperationException>(() => friends.RemoveFriendAsync("a", "b"));
            await access.ResolveLegacyGrantAsync("a", eventId, "b");
            await friends.RemoveFriendAsync("a", "b");
            await using var verify = await factory.CreateDbContextAsync();
            Assert.Equal(EventAccessLevel.Read, await new EventAccessService(verify, tx).GetAccessAsync("b", eventId));
        });
    }

    [Fact]
    public async Task UpgradeRetainsLegacyRowsWithoutInventingTheirOrigins()
    {
        await WithDatabase(async factory =>
        {
            await using var db = await factory.CreateDbContextAsync();
            await db.GetService<IMigrator>().MigrateAsync("20270101084556_add-friends-and-invites");
            var eventId = Guid.NewGuid();
            var routeId = Guid.NewGuid();
            db.Users.AddRange(Users("a"));
            db.Events.Add(NewEvent(eventId));
            db.EventRoutes.Add(new EventRoute { Id = routeId, EventId = eventId, Name = "Route", StartDate = DateTimeOffset.UtcNow, EndDate = DateTimeOffset.UtcNow, StartDateTimeZoneId = "UTC", EndDateTimeZoneId = "UTC" });
            await db.SaveChangesAsync();
            await db.Database.ExecuteSqlAsync($"INSERT INTO EventAcls (Id, EventId, UserId, AccessLevel) VALUES ({Guid.NewGuid()}, {eventId}, {"a"}, {3})");
            await db.Database.ExecuteSqlAsync($"INSERT INTO EventParticipants (Id, EventRouteId, UserId) VALUES ({Guid.NewGuid()}, {routeId}, {"a"})");
            await db.Database.MigrateAsync();
            await using var verify = await factory.CreateDbContextAsync();
            Assert.Null((await verify.EventAcls.SingleAsync()).GrantedByUserId);
            Assert.Null((await verify.EventParticipants.SingleAsync()).GrantedByUserId);
        });
    }

    [Fact]
    public async Task AccountDeletionIgnoresUnrelatedLegacyGrantsAndCleansOutgoingSources()
    {
        await WithDatabase(async factory =>
        {
            await using var db = await factory.CreateDbContextAsync();
            var eventId = Guid.NewGuid();
            var privateEventId = Guid.NewGuid();
            var routeId = Guid.NewGuid();
            db.Users.AddRange(Users("a", "b", "c"));
            db.Events.AddRange(NewEvent(eventId), NewEvent(privateEventId));
            db.EventRoutes.Add(new EventRoute { Id = routeId, EventId = eventId, Name = "Route", StartDate = DateTimeOffset.UtcNow, EndDate = DateTimeOffset.UtcNow, StartDateTimeZoneId = "UTC", EndDateTimeZoneId = "UTC" });
            db.EventAcls.AddRange(Grant(eventId, "a", "a", EventAccessLevel.Admin), Grant(eventId, "b", "b", EventAccessLevel.Admin),
                Grant(eventId, "c", "a", EventAccessLevel.Read),
                new EventAcl { EventId = privateEventId, UserId = "c", AccessLevel = EventAccessLevel.Admin });
            db.EventParticipants.Add(new EventParticipant { EventRouteId = routeId, UserId = "c", GrantedByUserId = "a" });
            db.Friends.AddRange(Friendship("a", "c"));
            await db.SaveChangesAsync();
            var tx = new AccessTransaction(factory);
            await tx.RunWithExistingContextAsync(db, async () =>
            {
                await FriendService.PrepareAccountDeletionAsync(db, "a");
                db.Users.Remove(await db.Users.SingleAsync(u => u.Id == "a"));
                return true;
            });
            await using var verify = await factory.CreateDbContextAsync();
            Assert.False(await verify.EventAcls.AnyAsync(a => a.GrantedByUserId == "a" || a.UserId == "a"));
            Assert.False(await verify.EventParticipants.AnyAsync());
            Assert.True(await verify.EventAcls.AnyAsync(a => a.EventId == privateEventId && a.GrantedByUserId == null));
        });
    }

    private static ApplicationUser[] Users(params string[] ids) => ids.Select(id => new ApplicationUser { Id = id, UserName = id }).ToArray();
    private static Event NewEvent(Guid id) => new() { Id = id, Name = "Event", StartDate = DateTimeOffset.UtcNow, EndDate = DateTimeOffset.UtcNow, StartDateTimeZoneId = "UTC", EndDateTimeZoneId = "UTC" };
    private static EventAcl Grant(Guid eventId, string target, string source, EventAccessLevel level) => new() { EventId = eventId, UserId = target, GrantedByUserId = source, AccessLevel = level };
    private static Friend[] Friendship(string a, string b) => [new() { OwnerId = a, FriendId = b }, new() { OwnerId = b, FriendId = a }];

    private static async Task WithDatabase(Func<IDbContextFactory<ApplicationDbContext>, Task> test)
    {
        var connection = Environment.GetEnvironmentVariable("GROUPTRACK_TEST_SQL");
        if (string.IsNullOrEmpty(connection)) Assert.Skip("Set GROUPTRACK_TEST_SQL to a SQL Server connection string.");
        var databaseName = $"GroupTrackTest_{Guid.NewGuid():N}";
        var masterBuilder = new SqlConnectionStringBuilder(connection) { InitialCatalog = "master" };
        await using (var masterConnection = new SqlConnection(masterBuilder.ConnectionString))
        {
            await masterConnection.OpenAsync();
            await using var createDatabase = masterConnection.CreateCommand();
            createDatabase.CommandText = $"CREATE DATABASE [{databaseName}]";
            await createDatabase.ExecuteNonQueryAsync();
        }

        var builder = new SqlConnectionStringBuilder(connection) { InitialCatalog = databaseName };
        IDbContextFactory<ApplicationDbContext> factory = new TestFactory(new DbContextOptionsBuilder<ApplicationDbContext>()
            .UseSqlServer(builder.ConnectionString)
            .ConfigureWarnings(w => w.Ignore(Microsoft.EntityFrameworkCore.Diagnostics.RelationalEventId.PendingModelChangesWarning))
            .Options);
        await using var db = await factory.CreateDbContextAsync();
        try { await db.Database.MigrateAsync(); await test(factory); }
        finally { await db.Database.EnsureDeletedAsync(); }
    }

    private sealed class TestFactory(DbContextOptions<ApplicationDbContext> options) : IDbContextFactory<ApplicationDbContext>
    {
        public ApplicationDbContext CreateDbContext() => new(options);
    }
}
