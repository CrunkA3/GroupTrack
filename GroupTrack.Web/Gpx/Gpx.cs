namespace GroupTrack.Web.Gpx;

using System.Collections.Generic;

public class Gpx
{
    public List<GpxRoute> Routes { get; } = [];
    public List<GpxTrack> Tracks { get; } = [];
    public List<GpxWaypoint> Waypoints { get; } = [];


    public IEnumerable<GpxPoint> GetSelectedRoutePoints()
    {
        return Routes
            .Where(r => r.IsSelected)
            .SelectMany(r => r)
            .AsEnumerable()
            .Concat(Tracks.Where(t => t.IsSelected).SelectMany(t => t).AsEnumerable())
            .OrderBy(p => p.Segment)
            .ThenBy(p => p.Index);
    }

    public object GetGpxGeoJson()
    {
        var features = new List<object>();

        // Tracks
        foreach (var track in Tracks.Where(t => t.IsSelected))
        {
            foreach (var segment in track.GroupBy(p => p.Segment))
            {
                var coordinates = segment
                    .Select(p => new[] { p.Lon, p.Lat })
                    .ToArray();

                if (coordinates.Length < 2)
                    continue;

                features.Add(new
                {
                    type = "Feature",
                    properties = new
                    {
                        kind = "track"
                    },
                    geometry = new
                    {
                        type = "LineString",
                        coordinates
                    }
                });
            }
        }

        // Routes
        foreach (var route in Routes.Where(r => r.IsSelected))
        {
            var coordinates = route
                .Select(p => new[] { p.Lon, p.Lat })
                .ToArray();

            if (coordinates.Length < 2)
                continue;

            features.Add(new
            {
                type = "Feature",
                properties = new
                {
                    kind = "route"
                },
                geometry = new
                {
                    type = "LineString",
                    coordinates
                }
            });
        }

        // Waypoints
        foreach (var waypoint in Waypoints.Where(w => w.IsSelected))
        {
            features.Add(new
            {
                type = "Feature",
                properties = new
                {
                    kind = "waypoint",
                    name = waypoint.Point.Name ?? ""
                },
                geometry = new
                {
                    type = "Point",
                    coordinates = new[] { waypoint.Point.Lon, waypoint.Point.Lat }
                }
            });
        }

        return new
        {
            type = "FeatureCollection",
            features
        };
    }


    /// <summary>
    /// Calculates the distance in meters between two TrackPoints using the Haversine formula.
    /// </summary>
    /// <param name="a">The first TrackPoint.</param>
    /// <param name="b">The second TrackPoint.</param>
    /// <returns>The distance in meters between the two TrackPoints.</returns>
    static double DistanceMeters(GpxPoint a, GpxPoint b)
    {
        const double R = 6_371_000; // Erdradius in Metern
        var dLat = double.DegreesToRadians(b.Lat - a.Lat);
        var dLon = double.DegreesToRadians(b.Lon - a.Lon);

        var h = Math.Pow(Math.Sin(dLat / 2), 2)
              + Math.Cos(double.DegreesToRadians(a.Lat))
              * Math.Cos(double.DegreesToRadians(b.Lat))
              * Math.Pow(Math.Sin(dLon / 2), 2);

        return 2 * R * Math.Asin(Math.Sqrt(h));
    }
}
