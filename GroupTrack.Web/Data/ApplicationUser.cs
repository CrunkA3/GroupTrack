using Microsoft.AspNetCore.Identity;
using System.ComponentModel.DataAnnotations;

namespace GroupTrack.Web.Data;

// Add profile data for application users by adding properties to the ApplicationUser class
public class ApplicationUser : IdentityUser
{
    [Length(3, 50)]
    public string DisplayName { get; set; } = string.Empty;

    [Length(1, 3)]
    public string ShortName { get; set; } = string.Empty;
}
