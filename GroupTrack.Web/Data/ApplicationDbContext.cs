using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using System.Reflection.Emit;

namespace GroupTrack.Web.Data;

public class ApplicationDbContext(DbContextOptions<ApplicationDbContext> options) : IdentityDbContext<ApplicationUser>(options)
{
    public DbSet<ApiToken> ApiTokens => Set<ApiToken>();
    public DbSet<PositionData> PositionData => Set<PositionData>();


    public DbSet<Event> Events => Set<Event>();
    public DbSet<EventRoute> EventRoutes => Set<EventRoute>();
    public DbSet<EventRoutePoint> EventRoutePoints => Set<EventRoutePoint>();
    public DbSet<EventAcl> EventAcls => Set<EventAcl>();
    public DbSet<EventParticipant> EventParticipants => Set<EventParticipant>();

    public DbSet<Invite> Invites => Set<Invite>();
    public DbSet<Friend> Friends => Set<Friend>();



    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);

        builder.Entity<ApiToken>(entity =>
        {
            entity.HasKey(e => e.Id);

            entity.Property(e => e.Name)
                .HasMaxLength(100)
                .IsRequired();

            entity.Property(e => e.TokenHash)
                .HasMaxLength(64)
                .IsRequired();

            entity.HasIndex(e => e.TokenHash)
                .IsUnique();

            entity.HasOne(e => e.User)
                .WithMany()
                .HasForeignKey(e => e.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });


        builder.Entity<PositionData>(entity =>
        {
            entity.HasKey(e => e.Id);

            entity.Property(e => e.Date)
                .IsRequired();

            entity.Property(e => e.Latitude)
                .IsRequired();

            entity.Property(e => e.Longitude)
                .IsRequired();

            entity.HasIndex(e => new { e.UserId, e.Date })
                .IsUnique();

            entity.HasOne(e => e.User)
                .WithMany()
                .HasForeignKey(e => e.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });


        builder.Entity<Invite>(entity =>
        {
            entity.HasOne(e => e.Creator)
                .WithMany()
                .HasForeignKey(e => e.CreatorId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<Friend>(entity =>
        {
            entity.HasOne(e => e.Owner)
                .WithMany()
                .HasForeignKey(e => e.OwnerId)
                .OnDelete(DeleteBehavior.Cascade);

            // NoAction: SQL Server rejects multiple cascade paths to the same table
            entity.HasOne(e => e.FriendUser)
                .WithMany()
                .HasForeignKey(e => e.FriendId)
                .OnDelete(DeleteBehavior.NoAction);
        });

        builder.Entity<EventAcl>(entity =>
        {
            entity.Property(e => e.GrantedByUserId).HasMaxLength(450);
            entity.HasIndex(e => new { e.EventId, e.UserId, e.GrantedByUserId })
                .IsUnique().HasFilter("[GrantedByUserId] IS NOT NULL");
            entity.HasIndex(e => new { e.EventId, e.UserId })
                .IsUnique().HasFilter("[GrantedByUserId] IS NULL");
            entity.HasOne(e => e.Event)
                .WithMany()
                .HasForeignKey(e => e.EventId)
                .OnDelete(DeleteBehavior.Cascade);

            entity.HasOne(e => e.User)
                .WithMany()
                .HasForeignKey(e => e.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<EventParticipant>(entity =>
        {
            entity.Property(e => e.GrantedByUserId).HasMaxLength(450);
            entity.HasIndex(e => new { e.EventRouteId, e.UserId, e.GrantedByUserId })
                .IsUnique().HasFilter("[GrantedByUserId] IS NOT NULL");
            entity.HasIndex(e => new { e.EventRouteId, e.UserId })
                .IsUnique().HasFilter("[GrantedByUserId] IS NULL");
            entity.HasOne(e => e.EventRoute)
                .WithMany(e => e.Participants)
                .HasForeignKey(e => e.EventRouteId)
                .OnDelete(DeleteBehavior.Cascade);

            entity.HasOne(e => e.User)
                .WithMany()
                .HasForeignKey(e => e.UserId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<EventRoute>(entity =>
        {
            entity.HasOne(e => e.Event)
                .WithMany(e => e.Routes)
                .HasForeignKey(e => e.EventId)
                .OnDelete(DeleteBehavior.Cascade);
        });

        builder.Entity<EventRoutePoint>(entity =>
        {
            entity.HasOne(e => e.EventRoute)
                .WithMany(e => e.RoutePoints)
                .HasForeignKey(e => e.EventRouteId)
                .OnDelete(DeleteBehavior.Cascade);
        });
    }
}
