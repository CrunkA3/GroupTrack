using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations;

namespace GroupTrack.Web.Data;

[Index(nameof(EventRouteId), nameof(Sequene), IsUnique = true)]
public class EventRoutePoint
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    public required int Sequene { get; set; }

    [Required]
    public required Guid EventRouteId { get; set; }

    public EventRoute EventRoute { get; set; } = null!;


    [Required]
    public required float Longitude { get; set; }

    [Required]
    public required float Latitude { get; set; }

    public float? Altitude { get; set; }
}
