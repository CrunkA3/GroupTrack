using GroupTrack.Web.API.Data;
using GroupTrack.Web.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace GroupTrack.Web.API.Services;

public partial class EventService(ILogger<EventService> logger, ApplicationDbContext dbContext)
{
    private readonly ILogger _logger = logger;
    private readonly ApplicationDbContext _dbContext = dbContext;


    private IQueryable<EventAcl> VisibleEventsQuery(string userId)
    {
        var friends = _dbContext.Friends
            .Where(f => f.FriendId == userId && f.ShareAllAccessLevel >= EventAccessLevel.Read);

        return _dbContext.EventAcls
            .Where(p => (p.UserId == userId && p.AccessLevel >= EventAccessLevel.Read) || friends.Any(f => f.OwnerId == p.UserId && p.AccessLevel == EventAccessLevel.Write));
    }


    /// <summary>
    /// Gets the access level of a user for a specific event, considering both direct access and access through friends.
    /// </summary>
    /// <param name="userId">The ID of the user.</param>
    /// <param name="eventId">The ID of the event.</param>
    /// <returns>The access level of the user for the specified event.</returns>
    public async Task<EventAccessLevel> GetAccessAsync(string userId, Guid eventId)
    {
        var friends = _dbContext.Friends
            .Where(f => f.FriendId == userId && f.ShareAllAccessLevel >= EventAccessLevel.Read);
        var access = await _dbContext.EventAcls
            .Where(p => (p.UserId == userId && p.EventId == eventId) || friends.Any(f => f.OwnerId == p.UserId && p.EventId == eventId))
            .OrderByDescending(p => p.AccessLevel)
            .Select(p => p.AccessLevel)
            .FirstOrDefaultAsync();
        return access;
    }


    /// <summary>
    /// Checks if the user has admin access to any events, either directly or through friends.
    /// </summary>
    /// <param name="userId">The ID of the user.</param>
    /// <param name="eventId">The ID of the event.</param>
    /// <returns>True if the user has admin access to the specified event; otherwise, false.</returns>
    public async Task<bool> IsAdminAsync(string userId, Guid eventId)
    {
        return await GetAccessAsync(userId, eventId) == EventAccessLevel.Admin;
    }






    /// <summary>
    /// Gets the events that the user has access to, either directly or through friends.
    /// </summary>
    /// <param name="userId">The ID of the user.</param>
    /// <returns>A collection of events.</returns>
    public async Task<IEnumerable<Event>> GetEventsAsync(string userId)
    {
        var eventsDirect = await VisibleEventsQuery(userId)
            .Include(p => p.Event)
            .Select(p => p.Event)
            .Distinct()
            .ToListAsync();

        LogRetrievingEvents(userId, eventsDirect.Count);

        return eventsDirect;
    }


    /// <summary>
    /// Gets a specific event by its ID, ensuring that the user has access to it.
    /// </summary>
    /// <param name="userId">The ID of the user.</param>
    /// <param name="eventId">The ID of the event.</param>
    /// <returns>The event.</returns>
    /// <exception cref="InvalidOperationException"></exception>
    /// <exception cref="UnauthorizedAccessException"></exception>
    public async Task<Event> GetEventAsync(string userId, Guid eventId)
    {
        var e = await _dbContext.Events.FirstOrDefaultAsync(e => e.Id == eventId) ?? throw new InvalidOperationException("Event not found.");

        if (!await VisibleEventsQuery(userId).AnyAsync(p => p.EventId == eventId))
        {
            throw new UnauthorizedAccessException("User does not have access to this event.");
        }

        return e;
    }



    /// <summary>
    /// Gets the participants of a specific event route that the user has access to, ensuring that the user has at least read access to the event route.
    /// </summary>
    /// <param name="userId">The ID of the user.</param>
    /// <param name="eventRouteId">The ID of the event route.</param>
    /// <returns>A list of event participants.</returns>
    /// <exception cref="UnauthorizedAccessException"></exception>
    public async Task<List<EventParticipant>> GetParticipantsAsync(string userId, Guid eventRouteId)
    {
        if (!await _dbContext.EventRoutes.AnyAsync(r => r.Id == eventRouteId && _dbContext.EventAcls.Any(a => a.EventId == r.EventId && a.UserId == userId && a.AccessLevel >= EventAccessLevel.Read)))
        {
            throw new UnauthorizedAccessException("User does not have access to this event route.");
        }
        var participants = await _dbContext.EventParticipants
            .Where(p => p.EventRouteId == eventRouteId)
            .Include(p => p.User)
            .ToListAsync();
        return participants;
    }


    /// <summary>
    /// Adds a participant to a specific event route, ensuring that the user has write access to the event route and that the participant does not already exist.
    /// </summary>
    /// <param name="userId">The ID of the user.</param>
    /// <param name="eventRouteId">The ID of the event route.</param>
    /// <param name="participantUserId">The ID of the participant user.</param>
    /// <returns></returns>
    /// <exception cref="UnauthorizedAccessException"></exception>
    /// <exception cref="InvalidOperationException"></exception>
    public async Task AddParticipantAsync(string userId, Guid eventRouteId, string participantUserId)
    {
        if (!await _dbContext.EventRoutes.AnyAsync(r => r.Id == eventRouteId && _dbContext.EventAcls.Any(a => a.EventId == r.EventId && a.UserId == userId && a.AccessLevel >= EventAccessLevel.Write)))
        {
            throw new UnauthorizedAccessException("User does not have write access to this event route.");
        }
        var existingParticipant = await _dbContext.EventParticipants
            .FirstOrDefaultAsync(p => p.EventRouteId == eventRouteId && p.UserId == participantUserId);

        if (existingParticipant is not null)
        {
            throw new InvalidOperationException("Participant already exists.");
        }


        var participant = new EventParticipant
        {
            EventRouteId = eventRouteId,
            UserId = participantUserId
        };

        _dbContext.EventParticipants.Add(participant);
        await _dbContext.SaveChangesAsync();
    }


    /// <summary>
    /// Removes a participant from a specific event route, ensuring that the user has write access to the event route and that the participant exists.
    /// </summary>
    /// <param name="userId">The ID of the user.</param>
    /// <param name="eventRouteId">The ID of the event route.</param>
    /// <param name="participantUserId">The ID of the participant user.</param>
    /// <returns></returns>
    /// <exception cref="UnauthorizedAccessException"></exception>
    /// <exception cref="InvalidOperationException"></exception>
    public async Task RemoveParticipantAsync(string userId, Guid eventRouteId, string participantUserId)
    {
        if (!await _dbContext.EventRoutes.AnyAsync(r => r.Id == eventRouteId && _dbContext.EventAcls.Any(a => a.EventId == r.EventId && a.UserId == userId && a.AccessLevel >= EventAccessLevel.Write)))
        {
            throw new UnauthorizedAccessException("User does not have write access to this event route.");
        }
        var participant = await _dbContext.EventParticipants.FirstOrDefaultAsync(p => p.EventRouteId == eventRouteId && p.UserId == participantUserId) ?? throw new InvalidOperationException("Participant does not exist.");

        _dbContext.EventParticipants.Remove(participant);
        await _dbContext.SaveChangesAsync();
    }




    /// <summary>
    /// Gets the routes for a specific event that the user has access to.
    /// </summary>
    /// <param name="userId">The ID of the user.</param>
    /// <param name="eventId">The ID of the event.</param>
    /// <returns>A collection of event route responses.</returns>
    /// <exception cref="UnauthorizedAccessException"></exception>
    public async Task<IEnumerable<EventRouteResponse>> GetEventRoutesAsync(string userId, Guid eventId)
    {
        if (!await VisibleEventsQuery(userId).AnyAsync(p => p.EventId == eventId))
        {
            throw new UnauthorizedAccessException("User does not have access to this event.");
        }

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
