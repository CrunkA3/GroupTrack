using GroupTrack.Web.Data;
using Microsoft.EntityFrameworkCore;

namespace GroupTrack.Web.API.Services;

/// <summary>
/// Resolves effective event access (direct ACL, "share all" friend grants, route participation)
/// and manages event sharing and route participants.
/// </summary>
public class EventAccessService(ApplicationDbContext dbContext)
{
    private readonly ApplicationDbContext _dbContext = dbContext;


    /// <summary>Events the user may at least read.</summary>
    public IQueryable<Event> VisibleEvents(string userId)
    {
        return _dbContext.Events.Where(e =>
            _dbContext.EventAcls.Any(a => a.EventId == e.Id && a.UserId == userId && a.AccessLevel >= EventAccessLevel.Read)
            || _dbContext.Friends.Any(f => f.FriendId == userId
                && f.ShareAllAccessLevel >= EventAccessLevel.Read
                && _dbContext.EventAcls.Any(a => a.EventId == e.Id && a.UserId == f.OwnerId && a.AccessLevel == EventAccessLevel.Admin))
            || _dbContext.EventParticipants.Any(p => p.UserId == userId && p.EventRoute.EventId == e.Id));
    }

    public async Task<EventAccessLevel> GetAccessAsync(string userId, Guid eventId)
    {
        var direct = await _dbContext.EventAcls
            .Where(a => a.EventId == eventId && a.UserId == userId)
            .Select(a => (EventAccessLevel?)a.AccessLevel)
            .MaxAsync() ?? EventAccessLevel.None;

        var shared = await _dbContext.Friends
            .Where(f => f.FriendId == userId
                && _dbContext.EventAcls.Any(a => a.EventId == eventId && a.UserId == f.OwnerId && a.AccessLevel == EventAccessLevel.Admin))
            .Select(f => (EventAccessLevel?)f.ShareAllAccessLevel)
            .MaxAsync() ?? EventAccessLevel.None;

        var level = direct > shared ? direct : shared;
        if (level >= EventAccessLevel.Read)
        {
            return level;
        }

        var participates = await _dbContext.EventParticipants
            .AnyAsync(p => p.UserId == userId && p.EventRoute.EventId == eventId);
        return participates ? EventAccessLevel.Read : level;
    }

    public async Task<bool> HasAccessAsync(string userId, Guid eventId, EventAccessLevel required)
        => await GetAccessAsync(userId, eventId) >= required;


    public async Task<List<EventAcl>> GetAclsAsync(string userId, Guid eventId)
    {
        await RequireAsync(userId, eventId, EventAccessLevel.Admin);

        return await _dbContext.EventAcls
            .Include(a => a.User)
            .Where(a => a.EventId == eventId)
            .OrderBy(a => a.User.DisplayName)
            .ThenBy(a => a.User.UserName)
            .ToListAsync();
    }

    /// <summary>Shares the event with a friend (or changes the friend's level).</summary>
    public async Task SetAccessAsync(string userId, Guid eventId, string targetUserId, EventAccessLevel level)
    {
        await RequireAsync(userId, eventId, EventAccessLevel.Admin);

        if (targetUserId == userId || level == EventAccessLevel.None)
        {
            throw new InvalidOperationException("Invalid share target or level.");
        }

        if (!await _dbContext.Friends.AnyAsync(f => f.OwnerId == userId && f.FriendId == targetUserId))
        {
            throw new InvalidOperationException("Events can only be shared with friends.");
        }

        var acl = await _dbContext.EventAcls.FirstOrDefaultAsync(a => a.EventId == eventId && a.UserId == targetUserId);
        if (acl is null)
        {
            _dbContext.EventAcls.Add(new EventAcl { EventId = eventId, UserId = targetUserId, AccessLevel = level });
        }
        else
        {
            acl.AccessLevel = level;
        }
        await _dbContext.SaveChangesAsync();
    }

    public async Task RemoveAccessAsync(string userId, Guid eventId, string targetUserId)
    {
        await RequireAsync(userId, eventId, EventAccessLevel.Admin);

        // Never remove the last admin
        var target = await _dbContext.EventAcls.FirstOrDefaultAsync(a => a.EventId == eventId && a.UserId == targetUserId);
        if (target is null)
        {
            return;
        }
        if (target.AccessLevel == EventAccessLevel.Admin
            && !await _dbContext.EventAcls.AnyAsync(a => a.EventId == eventId && a.UserId != targetUserId && a.AccessLevel == EventAccessLevel.Admin))
        {
            throw new InvalidOperationException("The last admin cannot be removed.");
        }

        _dbContext.EventAcls.Remove(target);
        await _dbContext.SaveChangesAsync();
    }


    public async Task<List<EventParticipant>> GetParticipantsAsync(string userId, Guid eventRouteId)
    {
        var eventId = await GetEventIdAsync(eventRouteId);
        await RequireAsync(userId, eventId, EventAccessLevel.Read);

        return await _dbContext.EventParticipants
            .Include(p => p.User)
            .Where(p => p.EventRouteId == eventRouteId)
            .OrderBy(p => p.User.DisplayName)
            .ThenBy(p => p.User.UserName)
            .ToListAsync();
    }

    public async Task AddParticipantAsync(string userId, Guid eventRouteId, string participantUserId)
    {
        var eventId = await GetEventIdAsync(eventRouteId);
        await RequireAsync(userId, eventId, EventAccessLevel.Write);

        if (participantUserId != userId
            && !await _dbContext.Friends.AnyAsync(f => f.OwnerId == userId && f.FriendId == participantUserId))
        {
            throw new InvalidOperationException("Only friends can be added as participants.");
        }

        if (await _dbContext.EventParticipants.AnyAsync(p => p.EventRouteId == eventRouteId && p.UserId == participantUserId))
        {
            return;
        }

        _dbContext.EventParticipants.Add(new EventParticipant { EventRouteId = eventRouteId, UserId = participantUserId });
        await _dbContext.SaveChangesAsync();
    }

    public async Task RemoveParticipantAsync(string userId, Guid eventRouteId, string participantUserId)
    {
        var eventId = await GetEventIdAsync(eventRouteId);
        await RequireAsync(userId, eventId, EventAccessLevel.Write);

        await _dbContext.EventParticipants
            .Where(p => p.EventRouteId == eventRouteId && p.UserId == participantUserId)
            .ExecuteDeleteAsync();
    }


    private async Task<Guid> GetEventIdAsync(Guid eventRouteId)
    {
        return await _dbContext.EventRoutes
            .Where(r => r.Id == eventRouteId)
            .Select(r => (Guid?)r.EventId)
            .FirstOrDefaultAsync()
            ?? throw new InvalidOperationException("Route not found.");
    }

    private async Task RequireAsync(string userId, Guid eventId, EventAccessLevel required)
    {
        if (!await HasAccessAsync(userId, eventId, required))
        {
            throw new UnauthorizedAccessException();
        }
    }
}
