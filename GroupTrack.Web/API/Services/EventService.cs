using GroupTrack.Web.API.Data;
using GroupTrack.Web.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Internal;

namespace GroupTrack.Web.API.Services;

public partial class EventService(ILogger<EventService> logger, IDbContextFactory<ApplicationDbContext> factory)
{
    private readonly ILogger _logger = logger;
    private readonly IDbContextFactory<ApplicationDbContext> _factory = factory;


    private IQueryable<EventAcl> VisibleEventsQuery(ApplicationDbContext dbContext, string userId)
    {
        var friends = dbContext.Friends
            .Where(f => f.FriendId == userId && f.ShareAllAccessLevel >= EventAccessLevel.Read);

        return dbContext.EventAcls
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
        await using var dbContext = await _factory.CreateDbContextAsync();

        var friends = dbContext.Friends
            .Where(f => f.FriendId == userId && f.ShareAllAccessLevel >= EventAccessLevel.Read);
        var access = await dbContext.EventAcls
            .Where(p => (p.UserId == userId && p.EventId == eventId) || friends.Any(f => f.OwnerId == p.UserId && p.EventId == eventId))
            .OrderByDescending(p => p.AccessLevel)
            .Select(p => p.AccessLevel)
            .FirstOrDefaultAsync();
        return access;
    }



    public async Task<List<EventAcl>> GetAclsAsync(string userId, Guid eventId)
    {
        if (!await IsAdminAsync(userId, eventId))
        {
            return [];
        }

        await using var dbContext = await _factory.CreateDbContextAsync();

        var acls = await dbContext.EventAcls
            .AsNoTracking()
            .Where(p => p.EventId == eventId)
            .Include(p => p.User)
            .ToListAsync();
        return acls;
    }





    /// <summary>
    /// Sets the access level of a target user for a specific event, ensuring that the requesting user has admin access to the event. If the target user already has an access level for the event, it will be updated; otherwise, a new access entry will be created.
    /// </summary>
    /// <param name="userId">The ID of the user making the request.</param>
    /// <param name="eventId">The ID of the event.</param>
    /// <param name="targetUserId">The ID of the target user whose access level is being set.</param>
    /// <param name="accessLevel">The access level to set for the target user.</param>
    /// <returns></returns>
    /// <exception cref="UnauthorizedAccessException"></exception>
    public async Task SetAccessAsync(string userId, Guid eventId, string targetUserId, EventAccessLevel accessLevel)
    {
        if (!await IsAdminAsync(userId, eventId))
        {
            throw new UnauthorizedAccessException("User does not have admin access to this event.");
        }

        await using var dbContext = await _factory.CreateDbContextAsync();

        var existingAcl = await dbContext.EventAcls.FirstOrDefaultAsync(p => p.UserId == targetUserId && p.EventId == eventId);


        if (existingAcl is not null)
        {
            if (existingAcl.AccessLevel == accessLevel)
            {
                // No change needed
                return;
            }

            if (existingAcl.AccessLevel == EventAccessLevel.Admin)
            {
                // Ensure that there is at least one other admin before removing admin access
                if (!dbContext.EventAcls.AsNoTracking().Any(e => e.EventId == eventId && e.AccessLevel == EventAccessLevel.Admin && e.UserId != targetUserId))
                {
                    throw new InvalidOperationException("Cannot remove admin access.");
                }
            }

            existingAcl.AccessLevel = accessLevel;
            dbContext.Update(existingAcl);
        }
        else
        {
            var newAcl = new EventAcl
            {
                UserId = targetUserId,
                EventId = eventId,
                AccessLevel = accessLevel
            };
            dbContext.EventAcls.Add(newAcl);
        }
        await dbContext.SaveChangesAsync();
    }



    public async Task RemoveAccessAsync(string userId, Guid eventId, string targetUserId)
    {
        if (!await IsAdminAsync(userId, eventId))
        {
            throw new UnauthorizedAccessException("User does not have admin access to this event.");
        }

        await using var dbContext = await _factory.CreateDbContextAsync();

        // Check if the target user has an access entry for the event
        var existingAcl = await dbContext.EventAcls.FirstOrDefaultAsync(p => p.UserId == targetUserId && p.EventId == eventId) ?? throw new InvalidOperationException("Access entry does not exist.");

        if (existingAcl.AccessLevel == EventAccessLevel.Admin)
        {
            // Ensure that there is at least one other admin before removing admin access
            if (!dbContext.EventAcls.AsNoTracking().Any(e => e.EventId == eventId && e.AccessLevel == EventAccessLevel.Admin && e.UserId != targetUserId))
            {
                throw new InvalidOperationException("Cannot remove admin access.");
            }
        }

        // Remove the access entry
        dbContext.EventAcls.Remove(existingAcl);
        await dbContext.SaveChangesAsync();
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
        await using var dbContext = await _factory.CreateDbContextAsync();

        var eventsDirect = await VisibleEventsQuery(dbContext, userId)
            .AsNoTracking()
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
        await using var dbContext = await _factory.CreateDbContextAsync();

        var e = await dbContext.Events.AsNoTracking().FirstOrDefaultAsync(e => e.Id == eventId) ?? throw new InvalidOperationException("Event not found.");

        if (!await VisibleEventsQuery(dbContext, userId).AnyAsync(p => p.EventId == eventId))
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
        await using var dbContext = await _factory.CreateDbContextAsync();

        if (!await dbContext.EventRoutes.AnyAsync(r => r.Id == eventRouteId && dbContext.EventAcls.Any(a => a.EventId == r.EventId && a.UserId == userId && a.AccessLevel >= EventAccessLevel.Read)))
        {
            throw new UnauthorizedAccessException("User does not have access to this event route.");
        }
        var participants = await dbContext.EventParticipants
            .AsNoTracking()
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
        await using var dbContext = await _factory.CreateDbContextAsync();

        if (!await dbContext.EventRoutes.AnyAsync(r => r.Id == eventRouteId && dbContext.EventAcls.Any(a => a.EventId == r.EventId && a.UserId == userId && a.AccessLevel >= EventAccessLevel.Write)))
        {
            throw new UnauthorizedAccessException("User does not have write access to this event route.");
        }
        var existingParticipant = await dbContext.EventParticipants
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

        dbContext.EventParticipants.Add(participant);
        await dbContext.SaveChangesAsync();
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
        await using var dbContext = await _factory.CreateDbContextAsync();

        if (!await dbContext.EventRoutes.AnyAsync(r => r.Id == eventRouteId && dbContext.EventAcls.Any(a => a.EventId == r.EventId && a.UserId == userId && a.AccessLevel >= EventAccessLevel.Write)))
        {
            throw new UnauthorizedAccessException("User does not have write access to this event route.");
        }
        var participant = await dbContext.EventParticipants.FirstOrDefaultAsync(p => p.EventRouteId == eventRouteId && p.UserId == participantUserId) ?? throw new InvalidOperationException("Participant does not exist.");

        dbContext.EventParticipants.Remove(participant);
        await dbContext.SaveChangesAsync();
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
        await using var dbContext = await _factory.CreateDbContextAsync();
        if (!await VisibleEventsQuery(dbContext, userId).AnyAsync(p => p.EventId == eventId))
        {
            throw new UnauthorizedAccessException("User does not have access to this event.");
        }

        var routes = await dbContext.EventRoutes
            .AsNoTracking()
            .Where(r => r.EventId == eventId && dbContext.EventAcls.Any(a => a.EventId == eventId && a.UserId == userId && a.AccessLevel >= EventAccessLevel.Read))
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
