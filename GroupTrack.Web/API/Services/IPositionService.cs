using GroupTrack.Web.API.Data;
using GroupTrack.Web.Data;

namespace GroupTrack.Web.API.Services;

public interface IPositionService
{
    public Task<IEnumerable<PositionResponseTrack>> GetPositionsAsync(string userId);
    public Task<bool> UpdatePositionAsync(string userId, PositionUpdateRequest request);
}
