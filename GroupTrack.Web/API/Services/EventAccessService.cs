using GroupTrack.Web.Data;
using Microsoft.EntityFrameworkCore;

namespace GroupTrack.Web.API.Services;

/// <summary>
/// Resolves effective event access (direct ACL, "share all" friend grants, route participation)
/// and manages event sharing and route participants.
/// </summary>
public class EventAccessService(ApplicationDbContext dbContext, AccessTransaction transaction)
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

    public Task<EventAccessLevel> GetAccessAsync(string userId, Guid eventId)
        => GetAccessAsync(_dbContext, userId, eventId);

    internal static async Task<EventAccessLevel> GetAccessAsync(ApplicationDbContext _dbContext, string userId, Guid eventId)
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

    public Task<T> ExecuteAuthorizedAsync<T>(string userId, Guid eventId, EventAccessLevel required, Func<ApplicationDbContext, Task<T>> mutate)
        => transaction.RunAsync(async db =>
        {
            await new EventAccessService(db, transaction).RequireAsync(userId, eventId, required);
            return await mutate(db);
        });

    public Task ExecuteAuthorizedAsync(string userId, Guid eventId, EventAccessLevel required, Func<ApplicationDbContext, Task> mutate)
        => ExecuteAuthorizedAsync(userId, eventId, required, async db => { await mutate(db); return true; });

    public async Task<List<EventAcl>> GetAclsAsync(string userId, Guid eventId)
    {
        await RequireAsync(userId, eventId, EventAccessLevel.Admin);

        var grants = await _dbContext.EventAcls.AsNoTracking()
            .Include(a => a.User)
            .Where(a => a.EventId == eventId)
            .ToListAsync();
        return grants.GroupBy(a => a.UserId)
            .Select(g =>
            {
                var result = g.FirstOrDefault(a => a.GrantedByUserId == null) ?? g.First();
                result.AccessLevel = g.Max(a => a.AccessLevel);
                return result;
            })
            .OrderBy(a => a.User.DisplayName).ThenBy(a => a.User.UserName).ToList();
    }

    /// <summary>Shares the event with a friend (or changes the friend's level).</summary>
    public Task SetAccessAsync(string userId, Guid eventId, string targetUserId, EventAccessLevel level)
    {
        if (targetUserId == userId || level < EventAccessLevel.Read || level > EventAccessLevel.Admin)
        {
            throw new InvalidOperationException("Invalid share target or level.");
        }

        return ExecuteAuthorizedAsync(userId, eventId, EventAccessLevel.Admin, async db =>
        {
            if (!await db.Friends.AnyAsync(f => f.OwnerId == userId && f.FriendId == targetUserId))
                throw new InvalidOperationException("Events can only be shared with friends.");
            var acl = await db.EventAcls.FirstOrDefaultAsync(a => a.EventId == eventId && a.UserId == targetUserId && a.GrantedByUserId == userId);
            if (acl is null)
                db.EventAcls.Add(new EventAcl { EventId = eventId, UserId = targetUserId, GrantedByUserId = userId, AccessLevel = level });
            else
            {
                if (acl.AccessLevel == EventAccessLevel.Admin && level != EventAccessLevel.Admin)
                    await new EventAccessService(db, transaction).EnsureOtherAdminAsync(eventId, acl.Id);
                acl.AccessLevel = level;
            }
        });
    }

    public Task RemoveAccessAsync(string userId, Guid eventId, string targetUserId)
    {
        return ExecuteAuthorizedAsync(userId, eventId, EventAccessLevel.Admin, async db =>
        {
            var targets = await db.EventAcls.Where(a => a.EventId == eventId && a.UserId == targetUserId).ToListAsync();
            if (targets.Any(a => a.AccessLevel == EventAccessLevel.Admin)
                && !await db.EventAcls.AnyAsync(a => a.EventId == eventId && a.UserId != targetUserId && a.AccessLevel == EventAccessLevel.Admin))
                throw new InvalidOperationException("The last admin cannot be removed.");
            db.EventAcls.RemoveRange(targets);
        });
    }

    private async Task EnsureOtherAdminAsync(Guid eventId, Guid excludedId)
    {
        if (!await _dbContext.EventAcls.AnyAsync(a => a.EventId == eventId && a.Id != excludedId && a.AccessLevel == EventAccessLevel.Admin))
            throw new InvalidOperationException("The last admin cannot be removed.");
    }

    // Explicitly retain a legacy grant independently of any friendship.
    public Task ResolveLegacyGrantAsync(string userId, Guid eventId, string targetUserId)
        => ExecuteAuthorizedAsync(userId, eventId, EventAccessLevel.Admin, async db =>
        {
            var legacy = await db.EventAcls.FirstOrDefaultAsync(a => a.EventId == eventId && a.UserId == targetUserId && a.GrantedByUserId == null);
            if (legacy is null) return;
            var independent = await db.EventAcls.FirstOrDefaultAsync(a => a.EventId == eventId && a.UserId == targetUserId && a.GrantedByUserId == targetUserId);
            if (independent is null)
                legacy.GrantedByUserId = targetUserId;
            else
            {
                if (legacy.AccessLevel > independent.AccessLevel) independent.AccessLevel = legacy.AccessLevel;
                db.EventAcls.Remove(legacy);
            }
        });

    public async Task<List<EventParticipant>> GetParticipantsAsync(string userId, Guid eventRouteId)
    {
        var eventId = await GetEventIdAsync(eventRouteId);
        await RequireAsync(userId, eventId, EventAccessLevel.Read);

        var participants = await _dbContext.EventParticipants.AsNoTracking()
            .Include(p => p.User)
            .Where(p => p.EventRouteId == eventRouteId)
            .ToListAsync();
        return participants.GroupBy(p => p.UserId)
            .Select(g => g.FirstOrDefault(p => p.GrantedByUserId == null) ?? g.First())
            .OrderBy(p => p.User.DisplayName).ThenBy(p => p.User.UserName).ToList();
    }

    public Task AddParticipantAsync(string userId, Guid eventRouteId, string participantUserId)
    {
        return transaction.RunAsync(async _dbContext =>
        {
            var service = new EventAccessService(_dbContext, transaction);
            var eventId = await service.GetEventIdAsync(eventRouteId);
            await service.RequireAsync(userId, eventId, EventAccessLevel.Write);
            if (participantUserId != userId && !await _dbContext.Friends.AnyAsync(f => f.OwnerId == userId && f.FriendId == participantUserId))
                throw new InvalidOperationException("Only friends can be added as participants.");
            if (!await _dbContext.EventParticipants.AnyAsync(p => p.EventRouteId == eventRouteId && p.UserId == participantUserId && p.GrantedByUserId == userId))
                _dbContext.EventParticipants.Add(new EventParticipant { EventRouteId = eventRouteId, UserId = participantUserId, GrantedByUserId = userId });
        });
    }

    public Task ResolveLegacyParticipantAsync(string userId, Guid eventRouteId, string participantUserId)
        => transaction.RunAsync(async db =>
        {
            var service = new EventAccessService(db, transaction);
            var eventId = await service.GetEventIdAsync(eventRouteId);
            await service.RequireAsync(userId, eventId, EventAccessLevel.Write);
            var legacy = await db.EventParticipants.FirstOrDefaultAsync(p => p.EventRouteId == eventRouteId && p.UserId == participantUserId && p.GrantedByUserId == null);
            if (legacy is null) return;
            if (await db.EventParticipants.AnyAsync(p => p.EventRouteId == eventRouteId && p.UserId == participantUserId && p.GrantedByUserId == participantUserId))
                db.EventParticipants.Remove(legacy);
            else
                legacy.GrantedByUserId = participantUserId;
        });

    public Task RemoveParticipantAsync(string userId, Guid eventRouteId, string participantUserId)
    {
        return transaction.RunAsync(async _dbContext =>
        {
            var service = new EventAccessService(_dbContext, transaction);
            var eventId = await service.GetEventIdAsync(eventRouteId);
            await service.RequireAsync(userId, eventId, EventAccessLevel.Write);
            await _dbContext.EventParticipants.Where(p => p.EventRouteId == eventRouteId && p.UserId == participantUserId).ExecuteDeleteAsync();
        });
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
