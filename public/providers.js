import { isCoordinate, limitTrackPoints, parseGeoJSONTrack } from "./core.js";

const adapters = new Map();

export function registerTrackAdapter(adapter) {
  if (!adapter || typeof adapter.id !== "string" || !adapter.id.trim()) {
    throw new TypeError("Ein Track-Adapter benötigt eine eindeutige id.");
  }
  if (typeof adapter.parse !== "function") {
    throw new TypeError(`Track-Adapter "${adapter.id}" benötigt parse(input).`);
  }
  if (adapters.has(adapter.id)) throw new Error(`Track-Adapter "${adapter.id}" ist bereits registriert.`);
  adapters.set(adapter.id, Object.freeze({ ...adapter }));
}

export function getTrackAdapter(id) {
  return adapters.get(id);
}

export function listTrackAdapters() {
  return [...adapters.values()].map(({ id, name, fileExtensions = [] }) => ({ id, name, fileExtensions }));
}

registerTrackAdapter({
  id: "geojson",
  name: "GeoJSON",
  fileExtensions: [".geojson", ".json"],
  parse: (input) => parseGeoJSONTrack(input),
});

registerTrackAdapter({
  id: "gpx",
  name: "GPX",
  fileExtensions: [".gpx"],
  parse: (input) => {
    if (typeof DOMParser === "undefined") throw new Error("GPX-Import ist nur im Browser verfügbar.");
    const document = new DOMParser().parseFromString(String(input), "application/xml");
    if (document.querySelector("parsererror") || !document.querySelector("gpx")) {
      throw new Error("Die GPX-Datei ist ungültig.");
    }
    const route = [...document.querySelectorAll("trkpt, rtept")]
      .map((point) => [Number(point.getAttribute("lon")), Number(point.getAttribute("lat"))])
      .filter(isCoordinate);
    if (route.length < 2) throw new Error("Der GPX-Track benötigt mindestens zwei gültige Punkte.");
    return route;
  },
});

export async function importTrack(adapterId, input, context = {}) {
  const adapter = getTrackAdapter(adapterId);
  if (!adapter) throw new Error(`Unbekannter Track-Adapter: ${adapterId}`);
  const route = await adapter.parse(input, context);
  if (!Array.isArray(route) || route.length < 2 || !route.every(isCoordinate)) {
    throw new Error(`Der Adapter "${adapterId}" hat keinen gültigen Track zurückgegeben.`);
  }
  return { route: limitTrackPoints(route), source: adapterId, importedAt: new Date().toISOString() };
}
