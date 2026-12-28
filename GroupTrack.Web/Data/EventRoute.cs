using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations;

namespace GroupTrack.Web.Data;

[Index(nameof(EventId), nameof(Name), IsUnique = true)]
public class EventRoute
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();


    [Required, StringLength(50, MinimumLength = 3)]
    public required string Name { get; set; }


    [Required]
    public required Guid EventId { get; set; }

    public Event Event { get; set; } = null!;


    [Required]
    public required DateTimeOffset StartDate { get; set; }

    [Required]
    public required DateTimeOffset EndDate { get; set; }

    [Required, StringLength(42)]
    public required string StartDateTimeZoneId { get; set; }

    [Required, StringLength(42)]
    public required string EndDateTimeZoneId { get; set; }


    public IEnumerable<EventRoutePoint> RoutePoints { get; set; } = null!;
    public IEnumerable<EventParticipant> Participants { get; set; } = null!;
}
