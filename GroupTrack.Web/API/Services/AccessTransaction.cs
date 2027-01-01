using GroupTrack.Web.Data;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

namespace GroupTrack.Web.API.Services;

// A single database-wide lock also covers access derived from friendship and participation.
public class AccessTransaction(IDbContextFactory<ApplicationDbContext> factory)
{
    public async Task<T> RunAsync<T>(Func<ApplicationDbContext, Task<T>> action)
    {
        for (var attempt = 0; ; attempt++)
        {
            await using var dbContext = await factory.CreateDbContextAsync();
            try
            {
                return await RunOnceAsync(dbContext, () => action(dbContext));
            }
            catch (SqlException ex) when (attempt < 2 && (ex.Number == 1205 || ex.Number == 51000))
            {
                await Task.Delay(TimeSpan.FromMilliseconds(50 * (attempt + 1)));
            }
            catch (DbUpdateException ex) when (attempt < 2 && ex.InnerException is SqlException { Number: 1205 })
            {
                await Task.Delay(TimeSpan.FromMilliseconds(50 * (attempt + 1)));
            }
        }
    }

    // The caller owns the context and must not retry a callback with external side effects.
    public Task<T> RunWithExistingContextAsync<T>(ApplicationDbContext dbContext, Func<Task<T>> action)
        => RunOnceAsync(dbContext, action);

    private static async Task<T> RunOnceAsync<T>(ApplicationDbContext dbContext, Func<Task<T>> action)
    {
        await using var transaction = await dbContext.Database.BeginTransactionAsync();
        await dbContext.Database.ExecuteSqlRawAsync("""
            DECLARE @result int;
            EXEC @result = sp_getapplock @Resource = 'GroupTrack.Access', @LockMode = 'Exclusive',
                @LockOwner = 'Transaction', @LockTimeout = 30000;
            IF @result < 0 THROW 51000, 'Unable to acquire access lock.', 1;
            """);
        var result = await action();
        await dbContext.SaveChangesAsync();
        await transaction.CommitAsync();
        return result;
    }

    public Task RunAsync(Func<ApplicationDbContext, Task> action) => RunAsync(async db => { await action(db); return true; });
}
