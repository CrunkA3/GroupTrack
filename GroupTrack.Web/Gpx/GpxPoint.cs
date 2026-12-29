namespace GroupTrack.Web.Gpx;

public enum PointKind { Waypoint, Route, Track }

public record GpxPoint(PointKind Kind, int Segment, int Index, double Lat, double Lon, double? Elevation, DateTimeOffset? Time, string? Name);