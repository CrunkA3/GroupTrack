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

public class FriendService(IDbContextFactory<ApplicationDbContext> factory)
{
    public static readonly TimeSpan InviteLifetime = TimeSpan.FromDays(7);

    private readonly IDbContextFactory<ApplicationDbContext> _factory = factory;





    /// <summary>
    /// Creates a new invite for the given user. The invite is valid for 7 days and can only be used once.
    /// </summary>
    /// <param name="userId">The ID of the user creating the invite.</param>
    /// <returns>The created invite.</returns>
    public async Task<Invite> CreateInviteAsync(string userId)
    {
        var invite = new Invite
        {
            Token = ToBase64Url(RandomNumberGenerator.GetBytes(24)),
            CreatorId = userId,
            ExpiresAt = DateTimeOffset.UtcNow.Add(InviteLifetime)
        };

        await using var dbContext = await _factory.CreateDbContextAsync();

        dbContext.Invites.Add(invite);
        await dbContext.SaveChangesAsync();
        return invite;
    }





    /// <summary>
    /// Gets all active invites for the given user. An invite is considered active if it has not been used, revoked, or expired.
    /// </summary>
    /// <param name="userId">The ID of the user whose active invites are being retrieved.</param>
    /// <returns>A list of active invites for the given user.</returns>
    public async Task<List<Invite>> GetActiveInvitesAsync(string userId)
    {
        var now = DateTimeOffset.UtcNow;
        await using var dbContext = await _factory.CreateDbContextAsync();
        return await dbContext.Invites
            .AsNoTracking()
            .Where(i => i.CreatorId == userId && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > now)
            .OrderByDescending(i => i.CreatedAt)
            .ToListAsync();
    }



    /// <summary>
    /// Revokes an invite for the given user. The invite is marked as revoked and can no longer be used.
    /// </summary>
    /// <param name="userId">The ID of the user revoking the invite.</param>
    /// <param name="inviteId">The ID of the invite to be revoked.</param>
    /// <returns>A task representing the asynchronous operation.</returns>
    public async Task RevokeInviteAsync(string userId, Guid inviteId)
    {
        await using var dbContext = await _factory.CreateDbContextAsync();
        await dbContext.Invites
            .Where(i => i.Id == inviteId && i.CreatorId == userId && i.RevokedAt == null)
            .ExecuteUpdateAsync(s => s.SetProperty(i => i.RevokedAt, DateTimeOffset.UtcNow));
    }





    /// <summary>
    /// Finds an invite by its token.
    /// </summary>
    /// <param name="token">The token of the invite to find.</param>
    /// <returns>The invite with the given token, or null if no such invite exists.</returns>
    public async Task<Invite?> FindInviteAsync(string token)
    {
        await using var dbContext = await _factory.CreateDbContextAsync();
        return await dbContext.Invites
            .AsNoTracking()
            .Include(i => i.Creator)
            .FirstOrDefaultAsync(i => i.Token == token);
    }





    /// <summary>
    /// Accepts an invite for the given user.
    /// </summary>
    /// <param name="token">The token of the invite to accept.</param>
    /// <param name="userId">The ID of the user accepting the invite.</param>
    /// <returns>The outcome of the invite acceptance.</returns>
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

        await using var dbContext = await _factory.CreateDbContextAsync();

        if (await AreFriendsAsync(userId, invite.CreatorId))
        {
            var claimedAlreadyFriends = await dbContext.Invites
                .Where(i => i.Id == invite.Id && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > DateTimeOffset.UtcNow)
                .ExecuteUpdateAsync(s => s
                    .SetProperty(i => i.UsedAt, DateTimeOffset.UtcNow)
                    .SetProperty(i => i.UsedByUserId, userId));

            if (claimedAlreadyFriends == 0)
            {
                return new(AcceptInviteResult.NotFound, null);
            }

            return new(AcceptInviteResult.AlreadyFriends, invite.Creator);
        }

        var friendships = new[]
        {
            new Friend { OwnerId = invite.CreatorId, FriendId = userId },
            new Friend { OwnerId = userId, FriendId = invite.CreatorId }
        };


        // Atomically claim the invite so it can only be used once
        var claimed = await dbContext.Invites
            .Where(i => i.Id == invite.Id && i.UsedAt == null && i.RevokedAt == null && i.ExpiresAt > DateTimeOffset.UtcNow)
            .ExecuteUpdateAsync(s => s
                .SetProperty(i => i.UsedAt, DateTimeOffset.UtcNow)
                .SetProperty(i => i.UsedByUserId, userId));


        if (claimed == 0)
        {
            return new(AcceptInviteResult.NotFound, null);
        }

        dbContext.Friends.AddRange(friendships);
        await dbContext.SaveChangesAsync();

        return new(AcceptInviteResult.Accepted, invite.Creator);
    }



    /// <summary>
    /// Checks if two users are friends. Friendship is bidirectional, so this method checks both directions.
    /// </summary>
    /// <param name="userId">The ID of the first user.</param>
    /// <param name="otherUserId">The ID of the second user.</param>
    /// <returns>True if the users are friends; otherwise, false.</returns>
    public async Task<bool> AreFriendsAsync(string userId, string otherUserId)
    {
        await using var dbContext = await _factory.CreateDbContextAsync();
        return await dbContext.Friends.AnyAsync(f => f.OwnerId == userId && f.FriendId == otherUserId);
    }



    /// <summary>
    /// Gets all friends for the given user. The friends are ordered by display name and then by username.
    /// </summary>
    /// <param name="userId">The ID of the user.</param>
    /// <returns>A list of friends for the given user.</returns>
    public async Task<List<Friend>> GetFriendsAsync(string userId)
    {
        await using var dbContext = await _factory.CreateDbContextAsync();
        return await dbContext.Friends
            .AsNoTracking()
            .Include(f => f.FriendUser)
            .Where(f => f.OwnerId == userId)
            .OrderBy(f => f.FriendUser.DisplayName)
            .ThenBy(f => f.FriendUser.UserName)
            .ToListAsync();
    }



    /// <summary>
    /// Sets the share-all access level for a friendship. This determines the level of access the owner grants to the friend on all events administered by the owner.
    /// </summary>
    /// <param name="userId">The ID of the user.</param>
    /// <param name="friendId">The ID of the friend.</param>
    /// <param name="level">The access level to set.</param>
    /// <returns>A task that represents the asynchronous operation.</returns>
    /// <exception cref="InvalidOperationException"></exception>
    public async Task SetShareAllAsync(string userId, string friendId, EventAccessLevel level)
    {
        if (level < EventAccessLevel.None || level > EventAccessLevel.Admin)
        {
            throw new InvalidOperationException("Invalid access level.");
        }

        await using var dbContext = await _factory.CreateDbContextAsync();
        await dbContext.Friends
            .Where(f => f.OwnerId == userId && f.FriendId == friendId)
            .ExecuteUpdateAsync(s => s.SetProperty(f => f.ShareAllAccessLevel, level));
    }

    public async Task SetShareTodayAsync(string userId, string friendId, bool share)
    {
        await using var dbContext = await _factory.CreateDbContextAsync();
        var updated = await dbContext.Friends
            .Where(f => f.OwnerId == userId && f.FriendId == friendId)
            .ExecuteUpdateAsync(s => s.SetProperty(f => f.ShareToday, share));
        if (updated == 0)
        {
            throw new InvalidOperationException("Friendship not found.");
        }
    }


    /// <summary>
    /// Removes a friendship between two users.
    /// </summary>
    /// <param name="userId">The ID of the user.</param>
    /// <param name="friendId">The ID of the friend.</param>
    /// <returns>A task that represents the asynchronous operation.</returns>
    /// <exception cref="InvalidOperationException"></exception>
    public async Task RemoveFriendAsync(string userId, string friendId)
    {
        await using var dbContext = await _factory.CreateDbContextAsync();
        await dbContext.Friends.Where(f => (f.OwnerId == userId && f.FriendId == friendId) || (f.OwnerId == friendId && f.FriendId == userId)).ExecuteDeleteAsync();
    }



    /// <summary>
    /// Converts a byte array to a Base64 URL-safe string. This is used for generating invite tokens that can be safely included in URLs without encoding issues.
    /// </summary>
    /// <param name="bytes">The byte array to convert.</param>
    /// <returns>A Base64 URL-safe string representation of the byte array.</returns>
    private static string ToBase64Url(byte[] bytes)
        => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}