using GroupTrack.Web.API.Services;
using GroupTrack.Web.Data;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Options;
using System.Security.Claims;
using System.Text.Encodings.Web;

namespace GroupTrack.Web;

public class ApiTokenAuthenticationHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory logger,
    UrlEncoder encoder,
    ApiTokenService tokenService,
    UserManager<ApplicationUser> userManager,
    SignInManager<ApplicationUser> signInManager)
    : AuthenticationHandler<AuthenticationSchemeOptions>(
        options, logger, encoder)
{
    public const string SchemeName = "ApiToken";

    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        if (!Request.Headers.TryGetValue(
                "Authorization", out var authorization))
        {
            return AuthenticateResult.NoResult();
        }

        var header = authorization.ToString();

        if (!header.StartsWith(
                "Bearer ", StringComparison.OrdinalIgnoreCase))
        {
            return AuthenticateResult.NoResult();
        }

        var token = header["Bearer ".Length..].Trim();

        if (string.IsNullOrEmpty(token))
        {
            return AuthenticateResult.Fail("Missing API token");
        }

        var apiToken = await tokenService.ValidateAsync(
            token, Context.RequestAborted);

        if (apiToken is null)
        {
            return AuthenticateResult.Fail("Invalid API token");
        }

        var user = await userManager.FindByIdAsync(apiToken.UserId);

        if (user is null)
        {
            return AuthenticateResult.Fail("User not found");
        }

        // Kontosperrung prüfen
        if (await userManager.IsLockedOutAsync(user))
        {
            return AuthenticateResult.Fail("User locked out");
        }

        // Identity-Anmeldevoraussetzungen prüfen
        if (!await signInManager.CanSignInAsync(user))
        {
            return AuthenticateResult.Fail("User cannot sign in");
        }

        // ClaimsPrincipal über Identity erstellen
        var principal = await signInManager.CreateUserPrincipalAsync(user);

        // Token-ID als zusätzlichen Claim hinterlegen
        var identity = principal.Identities.FirstOrDefault(
            x => x.IsAuthenticated);

        if (identity is null)
        {
            return AuthenticateResult.Fail("Invalid user identity");
        }

        identity.AddClaim(new Claim(
            "ApiTokenId",
            apiToken.Id.ToString()));

        // Authentication Ticket erstellen
        var ticket = new AuthenticationTicket(
            principal,
            SchemeName);

        return AuthenticateResult.Success(ticket);
    }
}