using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations;

namespace GroupTrack.Web.Data;


public enum EventAccessLevel
{
    None = 0,
    Read = 1,
    Write = 2,
    Admin = 3
}


[Index(nameof(EventId), nameof(UserId), IsUnique = true)]
public class EventAcl
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    public required Guid EventId { get; set; }

    public Event Event { get; set; } = null!;


    [Required]
    public required string UserId { get; set; }

    public ApplicationUser User { get; set; } = null!;

    [Required]
    public required EventAccessLevel AccessLevel { get; set; }
}
