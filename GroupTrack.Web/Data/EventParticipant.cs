using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations;

namespace GroupTrack.Web.Data;

public class EventParticipant
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();



    [Required]
    public required Guid EventRouteId { get; set; }

    public EventRoute EventRoute { get; set; } = null!;


    [Required]
    public required string UserId { get; set; }

    public ApplicationUser User { get; set; } = null!;

    // Null represents a legacy participation with unknown origin.
    public string? GrantedByUserId { get; set; }
}
