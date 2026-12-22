# Build Stage
FROM mcr.microsoft.com/dotnet/sdk:11.0 AS build
WORKDIR /src

# Projektdateien kopieren
COPY . .

# Restore und Publish
RUN dotnet restore
RUN dotnet publish -c Release -o /app/publish --no-restore

# Runtime Stage
FROM mcr.microsoft.com/dotnet/aspnet:11.0 AS runtime
WORKDIR /app

# Port konfigurieren
ENV ASPNETCORE_URLS=http://+:8080
EXPOSE 8080

# Veröffentlichte Dateien kopieren
COPY --from=build /app/publish .

# Anwendung starten
ENTRYPOINT ["dotnet", "GroupTrack.Web.dll"]
