using GroupTrack.Web.API.Data;
using GroupTrack.Web.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace GroupTrack.Web.API.Services;

public partial class EventService(ILogger<EventService> logger, ApplicationDbContext dbContext, EventAccessService accessService) : IEventService
{
    private readonly ILogger _logger = logger;
    private readonly ApplicationDbContext _dbContext = dbContext;
    private readonly EventAccessService _accessService = accessService;



    public async Task<IEnumerable<Event>> GetEventsAsync(string userId)
    {
        var events = await _accessService.VisibleEvents(userId).ToListAsync();

        LogRetrievingEvents(userId, events.Count);

        return events;
    }

    public async Task<IEnumerable<EventRouteResponse>> GetEventRoutesAsync(string userId, Guid eventId)
    {
        if (!await _accessService.HasAccessAsync(userId, eventId, EventAccessLevel.Read))
        {
            return [];
        }

        var routes = await _dbContext.EventRoutes
            .Where(r => r.EventId == eventId)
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
