using GroupTrack.Web.API.Data;
using GroupTrack.Web.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace GroupTrack.Web.API.Services;

public partial class EventService(ILogger<EventService> logger, ApplicationDbContext dbContext) : IEventService
{
    private readonly ILogger _logger = logger;
    private readonly ApplicationDbContext _dbContext = dbContext;



    public async Task<IEnumerable<Event>> GetEventsAsync(string userId)
    {
        var friends = _dbContext.Friends
            .Where(f => f.FriendId == userId && f.ShareAllAccessLevel >= EventAccessLevel.Read);


        var eventsDirect = await _dbContext.EventAcls
            .Where(p => (p.UserId == userId && p.AccessLevel >= EventAccessLevel.Read) || friends.Any(f => f.OwnerId == p.UserId && p.AccessLevel == EventAccessLevel.Write))
            .Include(p => p.Event)
            .Select(p => p.Event)
            .Distinct()
            .ToListAsync();

        LogRetrievingEvents(userId, eventsDirect.Count);

        return eventsDirect;
    }

    public async Task<IEnumerable<EventRouteResponse>> GetEventRoutesAsync(string userId, Guid eventId)
    {
        var routes = await _dbContext.EventRoutes
            .Where(r => r.EventId == eventId && _dbContext.EventAcls.Any(a => a.EventId == eventId && a.UserId == userId && a.AccessLevel >= EventAccessLevel.Read))
            .OrderBy(r => r.Name)
            .Select(r => new
            {
                r.Id,
                r.Name,
                Points = r.RoutePoints.OrderBy(p => p.Sequene).Select(p => new { p.Longitude, p.Latitude }).ToList()
            })
            .ToListAsync();

        return routes.Select(r => new EventRouteResponse(
            r.Id, r.Name, r.Points.Select(p => new double[] { p.Longitude, p.Latitude }).ToList()));
    }



    [LoggerMessage(Level = LogLevel.Trace, Message = "Retrieving events for ID: {UserId}. Total events found: {Count}")]
    private partial void LogRetrievingEvents(string userId, int count);
}
