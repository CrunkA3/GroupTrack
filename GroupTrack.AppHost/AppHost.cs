var builder = DistributedApplication.CreateBuilder(args);


builder.AddDotnetProject("webfrontend", "../GroupTrack.Web/GroupTrack.Web.csproj")
    .WithExternalHttpEndpoints()
    .WithHttpHealthCheck("/health");

builder.Build().Run();
