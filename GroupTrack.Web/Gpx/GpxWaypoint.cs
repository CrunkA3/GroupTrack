namespace GroupTrack.Web.Gpx;

public class GpxWaypoint(GpxPoint point)
{
    public GpxPoint Point { get; set; } = point;

    public bool IsSelected { get; set; } = true;
}