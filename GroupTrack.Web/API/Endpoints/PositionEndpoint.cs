using GroupTrack.Web.API.Data;
using GroupTrack.Web.API.Services;
using GroupTrack.Web.Data;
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

        position.MapPut("/", UpdatePosition)
            .DisableAntiforgery();

        return app;
    }

    private static async Task<IResult> UpdatePosition(PositionUpdateRequest request, IPositionService positionService, ClaimsPrincipal user)
    {
        var userId = user.FindFirstValue(ClaimTypes.NameIdentifier);

        if (string.IsNullOrEmpty(userId))
        {
            return Results.Unauthorized();
        }

        var result = await positionService.UpdatePositionAsync(userId, request);
        return result ? Results.NoContent() : Results.NotFound();
    }


    private static async Task<IResult> GetPositionsAsync(IPositionService positionService, ClaimsPrincipal user)
    {
        var userId = user.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrEmpty(userId))
        {
            return Results.Unauthorized();
        }
        var positions = await positionService.GetPositionsAsync(userId);
        return Results.Ok(positions);
    }
}
