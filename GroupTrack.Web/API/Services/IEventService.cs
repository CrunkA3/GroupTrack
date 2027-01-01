using GroupTrack.Web.API.Data;
using GroupTrack.Web.Data;

namespace GroupTrack.Web.API.Services;

public interface IEventService
{
    public Task<IEnumerable<Event>> GetEventsAsync(string userId);
    public Task<IEnumerable<EventRouteResponse>> GetEventRoutesAsync(string userId, Guid eventId);
}
