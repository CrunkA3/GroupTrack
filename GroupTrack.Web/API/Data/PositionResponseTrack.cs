namespace GroupTrack.Web.API.Data;

public class PositionResponseTrack
{
    public required string ItemId { get; set; }
    public required string UserName { get; set; }
    public required string DisplayName { get; set; }
    public required string ShortName { get; set; }


    public required IEnumerable<PositionResponsePosition> Positions { get; set; }
}
