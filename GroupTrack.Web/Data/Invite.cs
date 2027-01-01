using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace GroupTrack.Web.Data;

[Index(nameof(Token), IsUnique = true)]
public class Invite
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required, StringLength(64)]
    public required string Token { get; set; }

    [Required]
    public required string CreatorId { get; set; }

    public ApplicationUser Creator { get; set; } = null!;

    public DateTimeOffset CreatedAt { get; set; } = DateTimeOffset.UtcNow;

    public required DateTimeOffset ExpiresAt { get; set; }

    public DateTimeOffset? UsedAt { get; set; }

    public string? UsedByUserId { get; set; }

    public DateTimeOffset? RevokedAt { get; set; }


    public bool IsActive(DateTimeOffset now) => UsedAt is null && RevokedAt is null && ExpiresAt > now;
}
