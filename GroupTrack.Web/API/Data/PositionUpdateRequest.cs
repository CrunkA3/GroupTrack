namespace GroupTrack.Web.API.Data;

public record PositionUpdateRequest(DateTime Timestamp, double Latitude, double Longitude)
{
}
