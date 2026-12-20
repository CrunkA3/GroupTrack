export const STORAGE_KEY = "grouptrack.events.v1";
export const DEFAULT_CENTER = [8.5417, 47.3769];
export const MAX_TRACK_POINTS = 10_000;

export function limitTrackPoints(track, maxPoints = MAX_TRACK_POINTS) {
  const points = Array.isArray(track)
    ? track.filter(isCoordinate).map(([longitude, latitude]) => [Number(longitude), Number(latitude)])
    : [];
  const limit = Math.max(2, Math.floor(maxPoints));
  if (points.length <= limit) return points;
  return Array.from({ length: limit }, (_, index) => {
    const sourceIndex = Math.round((index * (points.length - 1)) / (limit - 1));
    return points[sourceIndex];
  });
}

export function makeId(prefix = "item") {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}

export function isCoordinate(value) {
  return Array.isArray(value)
    && value.length >= 2
    && Number.isFinite(Number(value[0]))
    && Number.isFinite(Number(value[1]))
    && Number(value[0]) >= -180
    && Number(value[0]) <= 180
    && Number(value[1]) >= -90
    && Number(value[1]) <= 90;
}

export function distanceKm(from, to) {
  if (!isCoordinate(from) || !isCoordinate(to)) return Infinity;
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const [longitude1, latitude1] = from.map(Number);
  const [longitude2, latitude2] = to.map(Number);
  const latitudeDelta = radians(latitude2 - latitude1);
  const longitudeDelta = radians(longitude2 - longitude1);
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(latitude1)) * Math.cos(radians(latitude2))
    * Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

export function estimateArrival(position, destination, paceKmh, now = Date.now()) {
  if (!isCoordinate(position) || !isCoordinate(destination)) return null;
  const pace = Number(paceKmh);
  if (!Number.isFinite(pace) || pace <= 0) return null;
  const durationMinutes = (distanceKm(position, destination) / pace) * 60;
  return new Date(now + durationMinutes * 60_000);
}

export function formatArrival(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return "–";
  return new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }).format(date);
}

export function createEvent(name, { status = "planned", route = [], pois = [], participants = [] } = {}) {
  return {
    id: makeId("event"),
    name: String(name).trim() || "Neues Event",
    status,
    createdAt: new Date().toISOString(),
    route,
    pois,
    participants,
  };
}

export function createDemoEvent() {
  const start = [8.5417, 47.3769];
  const trackA = [start, [8.549, 47.379], [8.557, 47.383], [8.565, 47.387]];
  const trackB = [[8.541, 47.377], [8.547, 47.373], [8.553, 47.369]];
  return {
    id: "demo-zurich",
    name: "Zürich City Run",
    status: "live",
    createdAt: new Date().toISOString(),
    route: [start, [8.549, 47.379], [8.557, 47.383], [8.565, 47.387], [8.574, 47.391]],
    pois: [
      { id: "poi-water", name: "Verpflegung Bellevue", type: "water", coordinates: [8.548, 47.378] },
      { id: "poi-checkpoint", name: "Zwischenziel", type: "checkpoint", coordinates: [8.562, 47.385] },
      { id: "poi-finish", name: "Ziel", type: "finish", coordinates: [8.574, 47.391] },
    ],
    participants: [
      { id: "participant-anna", name: "Anna", color: "#e76f51", paceKmh: 9.2, position: trackA.at(-1), track: trackA },
      { id: "participant-ben", name: "Ben", color: "#2a9d8f", paceKmh: 8.1, position: trackB.at(-1), track: trackB },
    ],
  };
}

export function loadEvents(storage = globalThis.localStorage) {
  try {
    const stored = JSON.parse(storage.getItem(STORAGE_KEY) ?? "null");
    if (Array.isArray(stored) && stored.length > 0) {
      const validEvents = stored.filter((event) => event
        && typeof event.id === "string"
        && typeof event.name === "string"
        && Array.isArray(event.route)
        && Array.isArray(event.pois)
        && Array.isArray(event.participants));
      if (validEvents.length > 0) {
        return validEvents.map((event) => ({
          id: event.id.slice(0, 100),
          name: event.name.slice(0, 64),
          status: ["planned", "live", "completed"].includes(event.status) ? event.status : "planned",
          createdAt: typeof event.createdAt === "string" ? event.createdAt : new Date().toISOString(),
          ...(typeof event.startsAt === "string" ? { startsAt: event.startsAt } : {}),
          ...(typeof event.completedAt === "string" ? { completedAt: event.completedAt } : {}),
          personConsents: Array.isArray(event.personConsents)
            ? [...new Set(event.personConsents.filter((id) => typeof id === "string"
              && event.participants.some((person) => person?.id === id)))]
            : [],
          route: limitTrackPoints(event.route),
          pois: event.pois.filter((poi) => poi && typeof poi.name === "string" && isCoordinate(poi.coordinates))
            .slice(0, 500)
            .map((poi) => ({
              id: typeof poi.id === "string" ? poi.id.slice(0, 100) : makeId("poi"),
              name: poi.name.slice(0, 48),
              type: ["water", "checkpoint", "finish"].includes(poi.type) ? poi.type : "water",
              coordinates: poi.coordinates.map(Number),
            })),
          participants: event.participants.filter((person) => person && typeof person.name === "string")
            .slice(0, 500)
            .map((person) => ({
              id: typeof person.id === "string" ? person.id.slice(0, 100) : makeId("participant"),
              name: person.name.slice(0, 48),
              color: /^#[0-9a-f]{6}$/i.test(person.color ?? "") ? person.color : "#6178e5",
              paceKmh: Number.isFinite(Number(person.paceKmh)) && Number(person.paceKmh) > 0 ? Math.min(Number(person.paceKmh), 40) : 5,
              position: isCoordinate(person.position) ? person.position.map(Number) : null,
              track: limitTrackPoints(person.track),
              ...(typeof person.source === "string" ? { source: person.source.slice(0, 64) } : {}),
            })),
          ...(event.sharing
            && /^[a-f0-9-]{36}$/i.test(event.sharing.id ?? "")
            && /^[a-f0-9]{64}$/i.test(event.sharing.token ?? "")
            && ["owner", "editor", "viewer"].includes(event.sharing.role)
            ? {
                sharing: {
                  id: event.sharing.id,
                  token: event.sharing.token,
                  role: event.sharing.role,
                  revision: Number.isInteger(event.sharing.revision) ? event.sharing.revision : 1,
                  pending: event.sharing.pending === true,
                  generation: Number.isInteger(event.sharing.generation) ? event.sharing.generation : 0,
                  ...(event.sharing.role === "owner"
                    && /^[a-f0-9]{64}$/i.test(event.sharing.viewerToken ?? "")
                    && /^[a-f0-9]{64}$/i.test(event.sharing.editorToken ?? "")
                    ? {
                        viewerToken: event.sharing.viewerToken,
                        editorToken: event.sharing.editorToken,
                        ...( /^[a-f0-9]{64}$/i.test(event.sharing.ownerToken ?? "")
                          ? { ownerToken: event.sharing.ownerToken }
                          : {}),
                      }
                    : {}),
                },
              }
            : {}),
        }));
      }
    }
  } catch {
    // Reset malformed browser storage to the demo event.
  }
  const events = [createDemoEvent()];
  saveEvents(events, storage);
  return events;
}

export function saveEvents(events, storage = globalThis.localStorage) {
  storage.setItem(STORAGE_KEY, JSON.stringify(events));
}

export function parseGeoJSONTrack(input) {
  const data = typeof input === "string" ? JSON.parse(input) : input;
  const features = data?.type === "FeatureCollection"
    ? data.features
    : data?.type === "Feature"
      ? [data]
      : [{ type: "Feature", geometry: data }];
  const routes = [];
  for (const feature of features ?? []) {
    const geometry = feature?.geometry;
    if (geometry?.type === "LineString" && Array.isArray(geometry.coordinates)) {
      routes.push(geometry.coordinates.filter(isCoordinate).map(([longitude, latitude]) => [Number(longitude), Number(latitude)]));
    } else if (geometry?.type === "MultiLineString" && Array.isArray(geometry.coordinates)) {
      for (const line of geometry.coordinates) {
        routes.push(line.filter(isCoordinate).map(([longitude, latitude]) => [Number(longitude), Number(latitude)]));
      }
    }
  }
  const route = routes.find((line) => line.length >= 2);
  if (!route) throw new Error("Keine gültige Track-Linie im GeoJSON gefunden.");
  return route;
}
