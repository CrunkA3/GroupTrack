import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_CENTER,
  STORAGE_KEY,
  createDemoEvent,
  createEvent,
  distanceKm,
  estimateArrival,
  formatArrival,
  isCoordinate,
  limitTrackPoints,
  loadEvents,
  parseGeoJSONTrack,
  saveEvents,
} from "../public/core.js";
import { getTrackAdapter, importTrack, listTrackAdapters, registerTrackAdapter } from "../public/providers.js";

test("validates longitude/latitude pairs without accepting invalid coordinates", () => {
  assert.equal(isCoordinate([180, 90]), true);
  assert.equal(isCoordinate([-180, -90]), true);
  assert.equal(isCoordinate([181, 0]), false);
  assert.equal(isCoordinate([0, Number.NaN]), false);
  assert.equal(isCoordinate("8,47"), false);
});

test("downsamples long tracks evenly while preserving both endpoints", () => {
  const track = Array.from({ length: 20_001 }, (_, index) => [index / 1000, 45]);
  const reduced = limitTrackPoints(track, 100);
  assert.equal(reduced.length, 100);
  assert.deepEqual(reduced[0], track[0]);
  assert.deepEqual(reduced.at(-1), track.at(-1));
  assert.deepEqual(limitTrackPoints([[0, 0], [181, 47]]), [[0, 0]]);
});

test("calculates a short distance and arrival time from a positive pace", () => {
  assert.ok(distanceKm([8.5417, 47.3769], [8.55, 47.3769]) > 0.6);
  assert.equal(distanceKm([0, 0], [0, 0]), 0);
  const arrival = estimateArrival([0, 0], [0.01, 0], 6, 0);
  assert.ok(arrival instanceof Date);
  assert.ok(arrival.getTime() > 0);
  assert.equal(estimateArrival([0, 0], [0.01, 0], 0), null);
  assert.equal(formatArrival(new Date(Number.NaN)), "–");
});

test("creates a fresh event with a name and a valid default demo event", () => {
  assert.equal(createEvent("  Testlauf  ").name, "Testlauf");
  assert.equal(createEvent(" ").name, "Neues Event");
  const demo = createDemoEvent();
  assert.equal(demo.status, "live");
  assert.ok(demo.participants.length > 0);
  assert.ok(demo.pois.length > 0);
  assert.ok(demo.route.every(isCoordinate));
});

test("loads a demo when storage is empty and round-trips saved events", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  const initial = loadEvents(storage);
  assert.equal(initial[0].id, "demo-zurich");
  assert.ok(values.has(STORAGE_KEY));
  const events = [createEvent("Gespeichert")];
  events[0].personConsents = ["participant-id"];
  events[0].participants = [{
    id: "participant-id",
    name: "Alex",
    color: "#6178e5",
    paceKmh: 5,
    position: null,
    track: [],
  }];
  saveEvents(events, storage);
  assert.deepEqual(loadEvents(storage), events);
});

test("loads demo data after malformed saved data", () => {
  const storage = {
    getItem: () => "{broken",
    setItem: () => {},
  };
  assert.equal(loadEvents(storage)[0].id, "demo-zurich");
});

test("sanitizes stored event data before using it in the app", () => {
  const saved = [{
    id: "x".repeat(200),
    name: "<img src=x>".repeat(10),
    status: "untrusted",
    route: [[8.5, 47.3], [181, 47]],
    pois: [{ id: "poi", name: "Versorgung", type: "unknown", coordinates: [8.5, 47.3] }, null],
    participants: [{ id: "person", name: "Alex", color: "red", paceKmh: 100, position: [8.5, 47.3], track: [[8.5, 47.3], [181, 47]] }],
    personConsents: ["person", "removed"],
  }];
  const storage = {
    getItem: () => JSON.stringify(saved),
    setItem: () => {},
  };
  const [event] = loadEvents(storage);
  assert.equal(event.id.length, 100);
  assert.equal(event.status, "planned");
  assert.deepEqual(event.route, [[8.5, 47.3]]);
  assert.equal(event.pois[0].type, "water");
  assert.equal(event.participants[0].color, "#6178e5");
  assert.equal(event.participants[0].paceKmh, 40);
  assert.deepEqual(event.participants[0].track, [[8.5, 47.3]]);
  assert.deepEqual(event.personConsents, ["person"]);
});

test("preserves only well-formed local share credentials", () => {
  const saved = [{
    id: "shared-id",
    name: "Gemeinsam",
    status: "live",
    route: [],
    pois: [],
    participants: [],
    sharing: {
      id: "12345678-1234-1234-1234-123456789abc",
      token: "a".repeat(64),
      role: "owner",
      ownerToken: "d".repeat(64),
      revision: 3,
      viewerToken: "b".repeat(64),
      editorToken: "c".repeat(64),
      pending: true,
      generation: 4,
    },
  }, {
    id: "broken-share",
    name: "Ungültige Freigabe",
    route: [],
    pois: [],
    participants: [],
    sharing: { id: "bad", token: "bad", role: "owner" },
  }];
  const storage = {
    getItem: () => JSON.stringify(saved),
    setItem: () => {},
  };
  const [event, invalid] = loadEvents(storage);
  assert.equal(event.sharing.role, "owner");
  assert.equal(event.sharing.ownerToken, "d".repeat(64));
  assert.equal(event.sharing.revision, 3);
  assert.equal(event.sharing.pending, true);
  assert.equal(event.sharing.generation, 4);
  assert.equal(invalid.sharing, undefined);
});

test("imports valid GeoJSON lines and rejects unsupported geometry", () => {
  const line = {
    type: "Feature",
    properties: {},
    geometry: { type: "LineString", coordinates: [[8.5, 47.3], [8.6, 47.4]] },
  };
  assert.deepEqual(parseGeoJSONTrack(line), line.geometry.coordinates);
  assert.throws(() => parseGeoJSONTrack({ type: "Point", coordinates: [0, 0] }), /Keine gültige Track-Linie/);
  assert.throws(() => parseGeoJSONTrack("{invalid"), SyntaxError);
});

test("exposes extensible GPX and GeoJSON adapters with strict adapter contracts", async () => {
  assert.deepEqual(listTrackAdapters().map((adapter) => adapter.id), ["geojson", "gpx"]);
  assert.equal(getTrackAdapter("garmin"), undefined);
  assert.throws(() => registerTrackAdapter({ id: "missing-parser" }), /benötigt parse/);
  assert.throws(() => registerTrackAdapter({ id: "geojson", parse: () => [] }), /bereits registriert/);
  const imported = await importTrack("geojson", {
    type: "LineString",
    coordinates: [[8.5, 47.3], [8.6, 47.4]],
  });
  assert.deepEqual(imported.route, [[8.5, 47.3], [8.6, 47.4]]);
  const longTrack = Array.from({ length: 20_001 }, (_, index) => [index / 100_000, 45]);
  const downsampled = await importTrack("geojson", { type: "LineString", coordinates: longTrack });
  assert.equal(downsampled.route.length, 10_000);
  assert.deepEqual(downsampled.route.at(-1), longTrack.at(-1));
  await assert.rejects(importTrack("garmin", ""), /Unbekannter Track-Adapter/);
  registerTrackAdapter({ id: "test-invalid", parse: () => [[181, 47]] });
  await assert.rejects(importTrack("test-invalid", ""), /keinen gültigen Track/);
});

test("keeps the Zurich seed location within valid map bounds", () => {
  assert.equal(isCoordinate(DEFAULT_CENTER), true);
});
