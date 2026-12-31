using GroupTrack.Web.API.Data;
using GroupTrack.Web.API.Services;
using GroupTrack.Web.Data;
using System.Security.Claims;

namespace GroupTrack.Web.API.Endpoints;

public static class EventEndpoint
{
    public static WebApplication MapEventEndpoints(this WebApplication app)
    {
        var position = app.MapGroup("/api/events")
            .WithTags("Event")
            .RequireAuthorization("ApiAuth");

        position.MapGet("/", GetEventsAsync)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .Produces<IEnumerable<Event>>()
            .DisableAntiforgery();

        return app;
    }


    private static async Task<IResult> GetEventsAsync(IEventService eventService, ClaimsPrincipal user)
    {
        var userId = user.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrEmpty(userId))
        {
            return Results.Unauthorized();
        }
        var events = await eventService.GetEventsAsync(userId);
        return Results.Ok(events);
    }
}
