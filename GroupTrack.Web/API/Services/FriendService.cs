using GroupTrack.Web.Data;
using Microsoft.EntityFrameworkCore;
using System.Security.Cryptography;

namespace GroupTrack.Web.API.Services;

public enum AcceptInviteResult
{
    Accepted,
    AlreadyFriends,
    NotFound,
    Expired,
    OwnInvite
}

public record AcceptInviteOutcome(AcceptInviteResult Result, ApplicationUser? Inviter);

public class FriendService(ApplicationDbContext dbContext, AccessTransaction transaction)
{
    public static readonly TimeSpan InviteLifetime = TimeSpan.FromDays(7);

    private readonly ApplicationDbContext _dbContext = dbContext;


    public async Task<Invite> CreateInviteAsync(string userId)
    {
        var invite = new Invite
        {
            Token = ToBase64Url(RandomNumberGenerator.GetBytes(24)),
            CreatorId = userId,
            ExpiresAt = DateTimeOffset.UtcNow.Add(InviteLifetime)
        };
        _dbContext.Invites.Add(invite);
        await _dbContext.SaveChangesAsync();
        return invite;
    }

    public async Task<List<Invite>> GetActiveInvitesAsync(string userId)
    {
        var now = DateTimeOffset.UtcNow;
        return await _dbContext.Invites
            .Where(i => i.CreatorId == userId && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > now)
            .OrderByDescending(i => i.CreatedAt)
            .ToListAsync();
    }

    public async Task RevokeInviteAsync(string userId, Guid inviteId)
    {
        await _dbContext.Invites
            .Where(i => i.Id == inviteId && i.CreatorId == userId && i.RevokedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(i => i.RevokedAt, DateTimeOffset.UtcNow));
    }

    public async Task<Invite?> FindInviteAsync(string token)
    {
        return await _dbContext.Invites
            .Include(i => i.Creator)
            .FirstOrDefaultAsync(i => i.Token == token);
    }

    public Task<AcceptInviteOutcome> AcceptInviteAsync(string token, string userId)
        => transaction.RunAsync(db => new FriendService(db, transaction).AcceptInviteCoreAsync(token, userId));

    private async Task<AcceptInviteOutcome> AcceptInviteCoreAsync(string token, string userId)
    {
        var invite = await FindInviteAsync(token);
        if (invite is null || invite.RevokedAt is not null || invite.UsedAt is not null)
        {
            return new(AcceptInviteResult.NotFound, null);
        }

        if (invite.ExpiresAt <= DateTimeOffset.UtcNow)
        {
            return new(AcceptInviteResult.Expired, null);
        }

        if (invite.CreatorId == userId)
        {
            return new(AcceptInviteResult.OwnInvite, invite.Creator);
        }

        if (await AreFriendsAsync(userId, invite.CreatorId))
        {
            return new(AcceptInviteResult.AlreadyFriends, invite.Creator);
        }

        var friendships = new[]
        {
            new Friend { OwnerId = invite.CreatorId, FriendId = userId },
            new Friend { OwnerId = userId, FriendId = invite.CreatorId }
        };
        try
        {
            await using var transaction = await _dbContext.Database.BeginTransactionAsync();

            // Atomically claim the invite so it can only be used once
            var claimed = await _dbContext.Invites
                .Where(i => i.Id == invite.Id && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > DateTimeOffset.UtcNow)
                .ExecuteUpdateAsync(s => s
                    .SetProperty(i => i.UsedAt, DateTimeOffset.UtcNow)
                    .SetProperty(i => i.UsedByUserId, userId));
            if (claimed == 0)
            {
                return new(AcceptInviteResult.NotFound, null);
            }

            _dbContext.Friends.AddRange(friendships);
            await _dbContext.SaveChangesAsync();
            await transaction.CommitAsync();
        }
        catch (DbUpdateException)
        {
            foreach (var friendship in friendships)
            {
                _dbContext.Entry(friendship).State = EntityState.Detached;
            }
            if (await AreFriendsAsync(userId, invite.CreatorId))
            {
                return new(AcceptInviteResult.AlreadyFriends, invite.Creator);
            }
            throw;
        }

        return new(AcceptInviteResult.Accepted, invite.Creator);
    }

    public Task<bool> AreFriendsAsync(string userId, string otherUserId)
        => _dbContext.Friends.AnyAsync(f => f.OwnerId == userId && f.FriendId == otherUserId);

    public async Task<List<Friend>> GetFriendsAsync(string userId)
    {
        return await _dbContext.Friends
            .AsNoTracking()
            .Include(f => f.FriendUser)
            .Where(f => f.OwnerId == userId)
            .OrderBy(f => f.FriendUser.DisplayName)
            .ThenBy(f => f.FriendUser.UserName)
            .ToListAsync();
    }

    public Task SetShareAllAsync(string userId, string friendId, EventAccessLevel level)
    {
        if (level < EventAccessLevel.None || level > EventAccessLevel.Admin)
            throw new InvalidOperationException("Invalid access level.");
        return transaction.RunAsync(async _dbContext => await _dbContext.Friends
            .Where(f => f.OwnerId == userId && f.FriendId == friendId)
            .ExecuteUpdateAsync(s => s.SetProperty(f => f.ShareAllAccessLevel, level)));
    }

    public Task RemoveFriendAsync(string userId, string friendId)
    {
        return transaction.RunAsync(async _dbContext =>
        {
            if (!await _dbContext.Friends.AnyAsync(f => (f.OwnerId == userId && f.FriendId == friendId) || (f.OwnerId == friendId && f.FriendId == userId)))
                return;
            var service = new EventAccessService(_dbContext, transaction);
            var legacyAcls = await _dbContext.EventAcls.Where(a => a.GrantedByUserId == null && (a.UserId == userId || a.UserId == friendId))
                .Select(a => new { a.EventId, a.UserId }).ToListAsync();
            var ambiguous = false;
            foreach (var legacy in legacyAcls)
                if (await service.HasAccessAsync(legacy.UserId == userId ? friendId : userId, legacy.EventId, EventAccessLevel.Admin))
                {
                    ambiguous = true;
                    break;
                }
            if (ambiguous)
                throw new InvalidOperationException("An older event grant has unknown provenance. An event admin must remove or explicitly reissue the affected grant before removing this friendship.");

            var legacyParticipants = await _dbContext.EventParticipants.Where(p => p.GrantedByUserId == null && (p.UserId == userId || p.UserId == friendId))
                .Select(p => new { p.EventRoute.EventId, p.UserId }).ToListAsync();
            var ambiguousParticipant = false;
            foreach (var legacy in legacyParticipants)
                if (await service.HasAccessAsync(legacy.UserId == userId ? friendId : userId, legacy.EventId, EventAccessLevel.Write))
                {
                    ambiguousParticipant = true;
                    break;
                }
            if (ambiguousParticipant)
                throw new InvalidOperationException("An older route participant has unknown provenance. An event editor must remove or explicitly retain the affected participation before removing this friendship.");

            var grants = await _dbContext.EventAcls.Where(a =>
                (a.UserId == friendId && a.GrantedByUserId == userId) ||
                (a.UserId == userId && a.GrantedByUserId == friendId)).ToListAsync();
            var ids = grants.Select(a => a.Id).ToList();
            foreach (var eventId in grants.Where(a => a.AccessLevel == EventAccessLevel.Admin).Select(a => a.EventId).Distinct())
                if (!await _dbContext.EventAcls.AnyAsync(a => a.EventId == eventId && a.AccessLevel == EventAccessLevel.Admin && !ids.Contains(a.Id)))
                    throw new InvalidOperationException("The last event admin cannot be removed.");

            _dbContext.EventAcls.RemoveRange(grants);
            await _dbContext.EventParticipants.Where(p =>
                (p.UserId == friendId && p.GrantedByUserId == userId) ||
                (p.UserId == userId && p.GrantedByUserId == friendId)).ExecuteDeleteAsync();
            await _dbContext.Friends.Where(f => (f.OwnerId == userId && f.FriendId == friendId) || (f.OwnerId == friendId && f.FriendId == userId)).ExecuteDeleteAsync();
        });
    }

    // Must run under AccessTransaction.RunWithExistingContextAsync alongside UserManager.DeleteAsync.
    public static async Task PrepareAccountDeletionAsync(ApplicationDbContext db, string userId)
    {
        var friendIds = db.Friends.Where(f => f.OwnerId == userId).Select(f => f.FriendId);
        var legacyAclEvents = await db.EventAcls.Where(a => a.GrantedByUserId == null && friendIds.Contains(a.UserId))
            .Select(a => a.EventId).Distinct().ToListAsync();
        var ambiguousAcl = false;
        foreach (var eventId in legacyAclEvents)
            if (await EventAccessService.GetAccessAsync(db, userId, eventId) >= EventAccessLevel.Admin) { ambiguousAcl = true; break; }
        var legacyParticipantEvents = await db.EventParticipants.Where(p => p.GrantedByUserId == null && friendIds.Contains(p.UserId))
            .Select(p => p.EventRoute.EventId).Distinct().ToListAsync();
        var ambiguousParticipant = false;
        foreach (var eventId in legacyParticipantEvents)
            if (await EventAccessService.GetAccessAsync(db, userId, eventId) >= EventAccessLevel.Write) { ambiguousParticipant = true; break; }
        if (ambiguousAcl || ambiguousParticipant)
            throw new InvalidOperationException("Resolve older event grants and route participants for your friends before deleting your account: ask an event admin or editor to remove them or explicitly retain them independently.");
        var removed = db.EventAcls.Where(a => a.UserId == userId || a.GrantedByUserId == userId);
        var affected = await removed.Where(a => a.AccessLevel == EventAccessLevel.Admin)
            .Select(a => a.EventId).Distinct().ToListAsync();
        foreach (var eventId in affected)
        {
            if (!await db.EventAcls.AnyAsync(a => a.EventId == eventId && a.AccessLevel == EventAccessLevel.Admin
                && a.UserId != userId && (a.GrantedByUserId == null || a.GrantedByUserId != userId)))
                throw new InvalidOperationException("Transfer event administration before deleting your account.");
        }
        foreach (var entry in db.ChangeTracker.Entries<EventAcl>().Where(e => e.Entity.UserId == userId || e.Entity.GrantedByUserId == userId).ToList())
            entry.State = EntityState.Detached;
        foreach (var entry in db.ChangeTracker.Entries<EventParticipant>().Where(e => e.Entity.UserId == userId || e.Entity.GrantedByUserId == userId).ToList())
            entry.State = EntityState.Detached;
        foreach (var entry in db.ChangeTracker.Entries<Friend>().Where(e => e.Entity.OwnerId == userId || e.Entity.FriendId == userId).ToList())
            entry.State = EntityState.Detached;
        await removed.ExecuteDeleteAsync();
        await db.EventParticipants.Where(p => p.UserId == userId || p.GrantedByUserId == userId).ExecuteDeleteAsync();
        await db.Friends.Where(f => f.OwnerId == userId || f.FriendId == userId).ExecuteDeleteAsync();
    }


    private static string ToBase64Url(byte[] bytes)
        => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
