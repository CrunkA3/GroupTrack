using GroupTrack.Web.Data;
using Microsoft.EntityFrameworkCore;
using System.Security.Cryptography;
using System.Text;

namespace GroupTrack.Web.API.Services;

public class ApiTokenService(ApplicationDbContext db)
{
    public async Task<string> CreateAsync(
        string userId,
        string name,
        CancellationToken ct = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(userId);
        ArgumentException.ThrowIfNullOrWhiteSpace(name);

        name = name.Trim();

        if (name.Length > 100)
            throw new ArgumentException(
                "Der Token-Name darf maximal 100 Zeichen enthalten.",
                nameof(name));

        // 256 Bit kryptografisch sicherer Zufall
        var token = "pat_" + Convert.ToHexString(
            RandomNumberGenerator.GetBytes(32));

        var apiToken = new ApiToken
        {
            UserId = userId,
            Name = name,
            TokenHash = HashToken(token),
            CreatedAt = DateTime.UtcNow
        };

        db.ApiTokens.Add(apiToken);

        await db.SaveChangesAsync(ct);

        // Nur bei der Erstellung zurückgeben
        return token;
    }

    public async Task<ApiToken?> ValidateAsync(
        string token,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(token))
            return null;

        if (token.Length != 68 ||
            !token.StartsWith("pat_", StringComparison.Ordinal) ||
            !token.AsSpan(4).ToString().All(Uri.IsHexDigit))
            return null;

        var hash = HashToken(token);

        var apiToken = await db.ApiTokens
            .Include(x => x.User)
            .FirstOrDefaultAsync(x =>
                x.TokenHash == hash &&
                x.RevokedAt == null,
                ct);

        if (apiToken is null)
            return null;

        await db.ApiTokens
            .Where(x => x.Id == apiToken.Id)
            .ExecuteUpdateAsync(x => x.SetProperty(y => y.LastUsedAt, DateTime.UtcNow), cancellationToken: ct);

        return apiToken;
    }

    public async Task<List<ApiToken>> GetTokensAsync(
        string userId,
        CancellationToken ct = default)
    {
        return await db.ApiTokens
            .AsNoTracking()
            .Where(x => x.UserId == userId)
            .OrderByDescending(x => x.CreatedAt)
            .ToListAsync(ct);
    }

    public async Task<bool> RevokeAsync(
        Guid tokenId,
        string userId,
        CancellationToken ct = default)
    {
        var token = await db.ApiTokens
            .FirstOrDefaultAsync(x =>
                x.Id == tokenId &&
                x.UserId == userId &&
                x.RevokedAt == null,
                ct);

        if (token is null)
            return false;

        token.RevokedAt = DateTime.UtcNow;

        await db.SaveChangesAsync(ct);

        return true;
    }

    private static string HashToken(string token)
    {
        var bytes = Encoding.UTF8.GetBytes(token);

        return Convert.ToHexString(
            SHA256.HashData(bytes));
    }
}