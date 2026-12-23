using System.ComponentModel.DataAnnotations;

namespace GroupTrack.Web.Data;



public class Event
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required, Length(3, 50)]
    public required string Name { get; set; }

    [Required]
    public required DateTimeOffset StartDate { get; set; }

    [Required]
    public required DateTimeOffset EndDate { get; set; }


    public IEnumerable<EventRoute> Routes { get; set; } = null!;
}


