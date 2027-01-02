using GroupTrack.Web.API.Data;
using GroupTrack.Web.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace GroupTrack.Web.API.Services;

public partial class PositionService(ILogger<PositionService> logger, ILogger<EventService> eventLogger, ApplicationDbContext dbContext)
{
    private readonly ILogger _logger = logger;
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
        var eventService = new EventService(eventLogger, _dbContext);
        var e = await eventService.GetEventAsync(userId, eventId);
           

        var positions = await _dbContext.PositionData
            .Where(p => p.UserId == userId && p.Date >= e.StartDate && p.Date <= e.EndDate)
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
