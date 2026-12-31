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
        var events = await _dbContext.EventAcls
            .Where(p => p.UserId == userId)
            .Include(p => p.Event)
            .Select(p => p.Event)
            .Distinct()
            .ToListAsync();

        LogRetrievingEvents(userId, events.Count);

        return events;
    }



    [LoggerMessage(Level = LogLevel.Trace, Message = "Retrieving events for ID: {UserId}. Total events found: {Count}")]
    private partial void LogRetrievingEvents(string userId, int count);
}
