namespace GroupTrack.Web.Data;

public class PositionData
{
    public Guid Id { get; set; } = Guid.NewGuid();

    public required string UserId { get; set; }

    public ApplicationUser User { get; set; } = null!;

    public required DateTimeOffset Date { get; set; }

    public required double Latitude { get; set; }

    public required double Longitude { get; set; }
}
