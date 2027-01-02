using GroupTrack.Web.API.Data;
using GroupTrack.Web.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace GroupTrack.Web.API.Services;

public partial class PositionService(ILogger<PositionService> logger, EventService eventService, ApplicationDbContext dbContext)
{
    private readonly ILogger _logger = logger;
    private readonly EventService _eventService = eventService;
    private readonly ApplicationDbContext _dbContext = dbContext;



    public async Task<IEnumerable<PositionResponseTrack>> GetPositionsAsync(string userId)
    {
        var positions = await _dbContext.PositionData
            .Where(p => p.UserId == userId)
            .Include(p => p.User)
            .ToListAsync();

        LogRetrievingPositions(userId, positions.Count);

        var result = positions
            .GroupBy(x => x.User)
            .Select(x => new PositionResponseTrack
            {
                ItemId = x.Key.Id,
                UserName = x.Key.UserName ?? x.Key.Id,
                DisplayName = x.Key.DisplayName ?? x.Key.UserName ?? x.Key.Id,
                ShortName = x.Key.ShortName ?? x.Key.DisplayName ?? x.Key.UserName ?? x.Key.Id,
                Positions = x.OrderBy(p => p.Date).Select(p => new PositionResponsePosition { Latitude = p.Latitude, Longitude = p.Longitude })
            });

        return result;
    }




    public async Task<IEnumerable<PositionResponseTrack>> GetPositionsAsync(string userId, Guid eventId)
    {
        var e = await _eventService.GetEventAsync(userId, eventId);

        var users = _dbContext.Users.Where(u => u.Id == userId ||
            _dbContext.EventParticipants.Any(p => p.UserId == u.Id && p.EventRoute.EventId == eventId));
        return await GetTracksAsync(users, e.StartDate, e.EndDate, inclusiveEnd: true);
    }

    public async Task<IEnumerable<PositionResponseTrack>> GetTodayAsync(string userId, TimeZoneInfo timeZone)
    {
        var today = TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, timeZone).Date;
        var start = DayBoundaryToUtc(today, timeZone);
        var end = DayBoundaryToUtc(today.AddDays(1), timeZone);
        var users = _dbContext.Users.Where(u => u.Id == userId ||
            _dbContext.Friends.Any(f => f.OwnerId == u.Id && f.FriendId == userId && f.ShareToday));
        return await GetTracksAsync(users, start, end, inclusiveEnd: false);
    }

    private static DateTime DayBoundaryToUtc(DateTime boundary, TimeZoneInfo timeZone)
    {
        if (timeZone.IsInvalidTime(boundary))
        {
            var invalid = boundary;
            do
            {
                boundary = boundary.AddMinutes(1);
            } while (timeZone.IsInvalidTime(boundary));

            while (boundary.Ticks - invalid.Ticks > 1)
            {
                var middle = invalid.AddTicks((boundary.Ticks - invalid.Ticks) / 2);
                if (timeZone.IsInvalidTime(middle))
                    invalid = middle;
                else
                    boundary = middle;
            }
        }

        if (timeZone.IsAmbiguousTime(boundary))
            return new DateTimeOffset(boundary, timeZone.GetAmbiguousTimeOffsets(boundary).Max()).UtcDateTime;

        return TimeZoneInfo.ConvertTimeToUtc(boundary, timeZone);
    }

    private async Task<IEnumerable<PositionResponseTrack>> GetTracksAsync(
        IQueryable<ApplicationUser> users, DateTimeOffset start, DateTimeOffset end, bool inclusiveEnd)
    {
        var people = await users.AsNoTracking().ToListAsync();
        var positions = await _dbContext.PositionData.AsNoTracking()
            .Where(p => users.Any(u => u.Id == p.UserId) && p.Date >= start &&
                (p.Date < end || (inclusiveEnd && p.Date == end)))
            .OrderBy(p => p.Date)
            .ToListAsync();

        var positionsByUser = positions.ToLookup(p => p.UserId);
        return people.Select(user => new PositionResponseTrack
            {
                ItemId = user.Id,
                UserName = user.UserName ?? user.Id,
                DisplayName = user.DisplayName ?? user.UserName ?? user.Id,
                ShortName = user.ShortName ?? user.DisplayName ?? user.UserName ?? user.Id,
                Positions = positionsByUser[user.Id].Select(p => new PositionResponsePosition { Latitude = p.Latitude, Longitude = p.Longitude })
            });
    }


    public async Task<bool> UpdatePositionAsync(string userId, PositionUpdateRequest request)
    {
        _dbContext.PositionData.Add(new PositionData { UserId = userId, Date = request.Timestamp, Latitude = request.Latitude, Longitude = request.Longitude });
        await _dbContext.SaveChangesAsync();

        LogUpdatingPosition(userId, request.Latitude, request.Longitude);
        return true;
    }



    [LoggerMessage(Level = LogLevel.Trace, Message = "Updating position for ID: {UserId} with Latitude: {Latitude}, Longitude: {Longitude}")]
    private partial void LogUpdatingPosition(string userId, double latitude, double longitude);

    [LoggerMessage(Level = LogLevel.Trace, Message = "Retrieving positions for ID: {UserId}. Total positions found: {Count}")]
    private partial void LogRetrievingPositions(string userId, int count);
}
