using GroupTrack.Web.API.Data;
using GroupTrack.Web.API.Services;
using GroupTrack.Web.Data;
using Microsoft.AspNetCore.Mvc;
using System.Security.Claims;

namespace GroupTrack.Web.API.Endpoints;

public static class PositionEndpoint
{
    public static WebApplication MapPositionEndpoints(this WebApplication app)
    {
        var position = app.MapGroup("/api/position")
            .WithTags("Position")
            .RequireAuthorization("ApiAuth");

        position.MapGet("/", GetPositionsAsync)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .Produces<IEnumerable<PositionData>>()
            .DisableAntiforgery();

        position.MapGet("/today", GetTodayAsync)
            .Produces<IEnumerable<PositionResponseTrack>>()
            .ProducesProblem(StatusCodes.Status400BadRequest);

        position.MapPut("/", UpdatePosition)
            .DisableAntiforgery();

        return app;
    }

    private static async Task<IResult> GetTodayAsync(PositionService positionService, ClaimsPrincipal user, [FromQuery] string timeZone)
    {
        var userId = user.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrEmpty(userId))
        {
            return Results.Unauthorized();
        }

        TimeZoneInfo zone;
        try
        {
            zone = TimeZoneInfo.FindSystemTimeZoneById(timeZone);
        }
        catch (TimeZoneNotFoundException)
        {
            return Results.BadRequest("Unknown time zone.");
        }
        catch (InvalidTimeZoneException)
        {
            return Results.BadRequest("Invalid time zone.");
        }

        return Results.Ok(await positionService.GetTodayAsync(userId, zone));
    }

    private static async Task<IResult> UpdatePosition(PositionUpdateRequest request, PositionService positionService, ClaimsPrincipal user)
    {
        var userId = user.FindFirstValue(ClaimTypes.NameIdentifier);

        if (string.IsNullOrEmpty(userId))
        {
            return Results.Unauthorized();
        }

        var result = await positionService.UpdatePositionAsync(userId, request);
        return result ? Results.NoContent() : Results.NotFound();
    }


    private static async Task<IResult> GetPositionsAsync(PositionService positionService, ClaimsPrincipal user, [FromQuery] Guid eventId)
    {
        var userId = user.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrEmpty(userId))
        {
            return Results.Unauthorized();
        }

        var positions = await positionService.GetPositionsAsync(userId, eventId);

        return Results.Ok(positions);
    }
}
