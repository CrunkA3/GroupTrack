namespace GroupTrack.Web.API.Data;

public record EventRouteResponse(Guid Id, string Name, IReadOnlyList<double[]> Points);
