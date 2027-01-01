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

public class FriendService(ApplicationDbContext dbContext)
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

    public async Task<AcceptInviteOutcome> AcceptInviteAsync(string token, string userId)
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

        // Atomically claim the invite so it can only be used once
        var claimed = await _dbContext.Invites
            .Where(i => i.Id == invite.Id && i.UsedAt == null && i.RevokedAt == null)
            .ExecuteUpdateAsync(s => s
                .SetProperty(i => i.UsedAt, DateTimeOffset.UtcNow)
                .SetProperty(i => i.UsedByUserId, userId));
        if (claimed == 0)
        {
            return new(AcceptInviteResult.NotFound, null);
        }

        _dbContext.Friends.Add(new Friend { OwnerId = invite.CreatorId, FriendId = userId });
        _dbContext.Friends.Add(new Friend { OwnerId = userId, FriendId = invite.CreatorId });
        await _dbContext.SaveChangesAsync();

        return new(AcceptInviteResult.Accepted, invite.Creator);
    }

    public Task<bool> AreFriendsAsync(string userId, string otherUserId)
        => _dbContext.Friends.AnyAsync(f => f.OwnerId == userId && f.FriendId == otherUserId);

    public async Task<List<Friend>> GetFriendsAsync(string userId)
    {
        return await _dbContext.Friends
            .Include(f => f.FriendUser)
            .Where(f => f.OwnerId == userId)
            .OrderBy(f => f.FriendUser.DisplayName)
            .ThenBy(f => f.FriendUser.UserName)
            .ToListAsync();
    }

    public async Task SetShareAllAsync(string userId, string friendId, EventAccessLevel level)
    {
        await _dbContext.Friends
            .Where(f => f.OwnerId == userId && f.FriendId == friendId)
            .ExecuteUpdateAsync(s => s.SetProperty(f => f.ShareAllAccessLevel, level));
    }

    public async Task RemoveFriendAsync(string userId, string friendId)
    {
        await _dbContext.Friends
            .Where(f => (f.OwnerId == userId && f.FriendId == friendId) || (f.OwnerId == friendId && f.FriendId == userId))
            .ExecuteDeleteAsync();

        // Revoke event access that was granted between the two users
        await _dbContext.EventAcls
            .Where(a => a.UserId == friendId
                && _dbContext.EventAcls.Any(o => o.EventId == a.EventId && o.UserId == userId && o.AccessLevel == EventAccessLevel.Admin))
            .ExecuteDeleteAsync();
        await _dbContext.EventAcls
            .Where(a => a.UserId == userId
                && _dbContext.EventAcls.Any(o => o.EventId == a.EventId && o.UserId == friendId && o.AccessLevel == EventAccessLevel.Admin))
            .ExecuteDeleteAsync();
    }


    private static string ToBase64Url(byte[] bytes)
        => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
