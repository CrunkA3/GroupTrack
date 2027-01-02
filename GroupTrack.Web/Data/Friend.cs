using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations;

namespace GroupTrack.Web.Data;

/// <summary>
/// One direction of a friendship. Two rows (A→B and B→A) exist per friendship.
/// <see cref="ShareAllAccessLevel"/> is the access <see cref="OwnerId"/> grants
/// <see cref="FriendId"/> on all events administered by the owner.
/// </summary>
[Index(nameof(OwnerId), nameof(FriendId), IsUnique = true)]
public class Friend
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    public required string OwnerId { get; set; }

    public ApplicationUser Owner { get; set; } = null!;

    [Required]
    public required string FriendId { get; set; }

    public ApplicationUser FriendUser { get; set; } = null!;

    public EventAccessLevel ShareAllAccessLevel { get; set; } = EventAccessLevel.None;

    public bool ShareToday { get; set; }

    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;
}
