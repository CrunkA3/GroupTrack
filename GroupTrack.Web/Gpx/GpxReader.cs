using System.Runtime.CompilerServices;
using System.Xml;
using System.Xml.Linq;

namespace GroupTrack.Web.Gpx;

public class GpxReader
{
    private static readonly XmlReaderSettings xmlReaderSettings = new()
    {
        Async = true,
        IgnoreWhitespace = true,
        IgnoreComments = true
    };


    public static async Task<Gpx> LoadAsync(Stream stream)
    {
        GpxPoint? previous = null;
        Gpx gpx = new();

        using var reader = XmlReader.Create(stream, xmlReaderSettings);

        List<GpxPoint>? gpxPoints = null;

        await foreach (var point in ReadPointsAsync(reader))
        {
            if (point.Kind == PointKind.Waypoint)
            {
                gpx.Waypoints.Add(new GpxWaypoint(point));
                continue;
            }

            if (previous?.Segment != point.Segment)
            {
                if (point.Kind == PointKind.Route)
                {
                    gpxPoints = new GpxRoute();
                    gpx.Routes.Add((GpxRoute)gpxPoints);
                }
                else
                {
                    gpxPoints = new GpxTrack();
                    gpx.Tracks.Add((GpxTrack)gpxPoints);
                }
            }

            if (gpxPoints is null)
                throw new InvalidOperationException("GpxPoint list is null.");
            gpxPoints.Add(point);


            previous = point;
        }

        return gpx;
    }




    /// <summary>
    /// Reads TrackPoints from a GPX file stream asynchronously.
    /// </summary>
    /// <param name="stream">The GPX file stream.</param>
    /// <param name="ct">A cancellation token.</param>
    /// <returns>An asynchronous sequence of TrackPoints.</returns>
    static async IAsyncEnumerable<GpxPoint> ReadPointsAsync(
        XmlReader reader,
        [EnumeratorCancellation] CancellationToken ct = default)
    {

        await reader.MoveToContentAsync();
        var segment = 0;
        var index = 0;

        while (!reader.EOF)
        {
            ct.ThrowIfCancellationRequested();

            PointKind? kind = reader.NodeType == XmlNodeType.Element
                ? reader.LocalName switch
                {
                    "wpt" => PointKind.Waypoint,
                    "rtept" => PointKind.Route,
                    "trkpt" => PointKind.Track,
                    _ => null
                }
                : null;

            if (kind is null)
            {
                if (reader.NodeType == XmlNodeType.Element &&
                    reader.LocalName is "rte" or "trkseg")
                    segment++;

                await reader.ReadAsync();
                continue;
            }

            var element = (XElement)await XNode.ReadFromAsync(reader, ct);
            var ns = element.Name.Namespace;

            index++;

            yield return new GpxPoint(
                kind.Value,
                segment,
                index,
                (double)element.Attribute("lat")!,
                (double)element.Attribute("lon")!,
                (double?)element.Element(ns + "ele"),
                (DateTimeOffset?)element.Element(ns + "time"),
                (string?)element.Element(ns + "name"));
        }
    }

}
