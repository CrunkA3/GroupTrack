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
  await assert.rejects(importTrack("garmin", ""), /Unbekannter Track-Adapter/);
  registerTrackAdapter({ id: "test-invalid", parse: () => [[181, 47]] });
  await assert.rejects(importTrack("test-invalid", ""), /keinen gültigen Track/);
});

test("keeps the Zurich seed location within valid map bounds", () => {
  assert.equal(isCoordinate(DEFAULT_CENTER), true);
});
