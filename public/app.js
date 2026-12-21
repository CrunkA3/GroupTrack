import {
  DEFAULT_CENTER,
  createEvent,
  distanceKm,
  estimateArrival,
  formatArrival,
  isCoordinate,
  limitTrackPoints,
  loadEvents,
  makeId,
  saveEvents,
} from "./core.js";
import { importTrack, listTrackAdapters } from "./providers.js";
import * as maplibregl from "/vendor/maplibre-gl.mjs";

const $ = (selector) => document.querySelector(selector);
const elements = {
  map: $("#map"),
  eventSelect: $("#event-select"),
  participantList: $("#participant-list"),
  participantCount: $("#participant-count"),
  poiList: $("#poi-list"),
  routeDistance: $("#route-distance"),
  eventName: $("#map-event-name"),
  eventStatus: $("#event-status-label"),
  statusDot: $(".status-dot"),
  statusButton: $("#toggle-event-status"),
  mapHint: $("#map-hint"),
  mapDetails: $("#map-details"),
  toast: $("#toast"),
  participantDialog: $("#participant-dialog"),
  eventDialog: $("#event-dialog"),
  poiDialog: $("#poi-dialog"),
  positionDialog: $("#position-dialog"),
  shareDialog: $("#share-dialog"),
  elevationProfile: $("#elevation-profile"),
  profileChart: $("#profile-chart"),
  profileStats: $("#profile-stats"),
  profileTitle: $("#profile-title"),
  terrainButton: $("#terrain-button"),
};
let events = loadEvents();
const PEOPLE_STORAGE_KEY = "grouptrack.people.v1";
let peopleLoadError = false;
let people = loadPeople();
let activeEventId = events[0]?.id;
let map;
let mapReady = false;
let markers = [];
let mapMode = null;
let pendingPoiCoordinates = null;
let pendingPoiEventId = null;
let pendingPositionEventId = null;
let personDialogEventId = null;
let personDialogBusy = false;
let garminTokenRequestGeneration = 0;
let toastTimeout;
let positionWatchId = null;
let terrainEnabled = true;
let elevationProfileTimer;
const elevationCache = new Map();
const syncTimers = new Map();
const syncInProgress = new Set();
const syncRetryDelays = new Map();
const selfParticipantIds = new Map();

const activeEvent = () => events.find((event) => event.id === activeEventId) ?? events[0];
const canEditEvent = (event = activeEvent()) => event?.sharing?.role !== "viewer";
const safeColor = (color) => /^#[0-9a-f]{6}$/i.test(color ?? "") ? color : "#6178e5";
const formattedDistance = (kilometres) => `${kilometres.toFixed(1)} km`;
const makeSecret = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
};

function notify(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => elements.toast.classList.remove("visible"), 3000);
}

function persist(event = activeEvent()) {
  if (event?.sharing && canEditEvent(event)) {
    event.sharing.pending = true;
    event.sharing.generation = (event.sharing.generation ?? 0) + 1;
  }
  try {
    saveEvents(events);
  } catch {
    notify("Speichern nicht möglich. Prüfe den freien Speicherplatz im Browser.");
  }
  if (event?.sharing && canEditEvent(event)) scheduleSharedSync(event);
}

function getSharedEventData(event) {
  const { id, sharing, personConsents, ...data } = event;
  return data;
}

function normalizePeople(stored) {
  if (!Array.isArray(stored)) throw new Error("Ungültige Personenliste.");
  return stored.filter((person) => person && /^participant-[a-f0-9-]{36}$/i.test(person.id ?? "")
    && typeof person.name === "string").map((person) => ({
      id: person.id,
      name: person.name.slice(0, 48),
      color: safePersonColor(person.color),
      paceKmh: Number(person.paceKmh) > 0 && Number(person.paceKmh) <= 40 ? Number(person.paceKmh) : 5,
      ...(/^[a-f0-9]{64}$/i.test(person.ownerToken ?? "") ? { ownerToken: person.ownerToken } : {}),
    }));
}

function readStoredPeople() {
  return normalizePeople(JSON.parse(localStorage.getItem(PEOPLE_STORAGE_KEY) ?? "[]"));
}

function loadPeople() {
  try {
    return readStoredPeople();
  } catch (error) {
    console.error("Personenliste konnte nicht geladen werden.", error);
    peopleLoadError = true;
    return [];
  }
}

async function updateStoredPeople(update) {
  if (!navigator.locks?.request) {
    throw new Error("Die sichere tabübergreifende Personenspeicherung wird von diesem Browser nicht unterstützt.");
  }
  return navigator.locks.request(PEOPLE_STORAGE_KEY, async () => {
    const latest = readStoredPeople();
    const updated = update(latest);
    localStorage.setItem(PEOPLE_STORAGE_KEY, JSON.stringify(updated));
    people = updated;
    return updated;
  });
}

async function registerPerson(person) {
  const response = await fetch("/api/people", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: person.id, ownerToken: person.ownerToken }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "Personenzugang konnte nicht erstellt werden.");
  if (result.ownerToken !== person.ownerToken) {
    throw new Error("Der gespeicherte Personenzugang stimmt nicht überein.");
  }
}

function safePersonColor(color) {
  return /^#[0-9a-f]{6}$/i.test(color ?? "") ? color : "#6178e5";
}

function personTokens(event) {
  const ids = new Set(event.participants.map((person) => person.id));
  const consents = new Set(event.personConsents ?? []);
  return Object.fromEntries(people.filter((person) => ids.has(person.id) && consents.has(person.id) && person.ownerToken)
    .map((person) => [person.id, person.ownerToken]));
}

function sharedEventUpdate(event) {
  return {
    event: getSharedEventData(event),
    personTokens: personTokens(event),
    ...(event.personConsents ? { personConsents: event.personConsents } : {}),
  };
}

window.addEventListener("storage", (event) => {
  if (event.key === PEOPLE_STORAGE_KEY) {
    people = loadPeople();
    if (elements.participantDialog.open) populatePersonSelect($("#person-select").value);
  } else if (event.key === STORAGE_KEY) {
    const selectedId = activeEventId;
    events = loadEvents();
    activeEventId = events.some((item) => item.id === selectedId) ? selectedId : events[0]?.id;
    if (mapReady) {
      renderEvents();
      focusEvent(activeEvent());
    }
  }
});

function saveLocalEvents() {
  try {
    saveEvents(events);
  } catch {
    notify("Speichern nicht möglich. Prüfe den freien Speicherplatz im Browser.");
  }
}

function scheduleSharedSync(event, delay = 2500) {
  const id = event.sharing?.id;
  if (!id || !event.sharing.token || syncTimers.has(id)) return;
  syncTimers.set(id, setTimeout(() => {
    syncTimers.delete(id);
    const current = events.find((item) => item.id === event.id && item.sharing?.id === id);
    if (current) pushSharedEvent(current);
  }, delay));
}

async function pushSharedEvent(event) {
  const sharing = event.sharing;
  if (!sharing?.pending || !canEditEvent(event) || syncInProgress.has(sharing.id)) return;
  syncInProgress.add(sharing.id);
  try {
    const update = sharedEventUpdate(event);
    const updateSnapshot = JSON.stringify(update);
    const response = await fetch(`/api/shared-events/${encodeURIComponent(sharing.id)}`, {
      method: "PUT",
      headers: { Authorization: "Bearer " + sharing.token, "Content-Type": "application/json" },
      body: JSON.stringify({ ...update, revision: sharing.revision }),
    });
    const result = await response.json();
    if (response.status === 409) {
      await resolveSharedConflict(event, result.revision);
      return;
    }
    if (response.status === 404 || response.status === 410) {
      delete event.sharing;
      saveLocalEvents();
      renderEvents();
      notify("Freigabe beendet. Dieses Event ist jetzt lokal gespeichert.");
      return;
    }
    if (!response.ok) throw new Error(result.error ?? "Synchronisieren fehlgeschlagen.");
    syncRetryDelays.delete(sharing.id);
    const current = events.find((item) => item.id === event.id && item.sharing?.id === sharing.id);
    if (!current) return;
    const currentSharing = current.sharing;
    currentSharing.revision = Math.max(currentSharing.revision ?? 0, result.revision);
    currentSharing.conflict = false;
    const stillCurrent = JSON.stringify(sharedEventUpdate(current)) === updateSnapshot;
    currentSharing.pending = !stillCurrent;
    if (!stillCurrent) currentSharing.generation = (currentSharing.generation ?? 0) + 1;
    saveLocalEvents();
  } catch (error) {
    syncRetryDelays.set(sharing.id, Math.min((syncRetryDelays.get(sharing.id) ?? 2500) * 2, 60_000));
    notify(`Lokal gespeichert, aber nicht synchronisiert: ${error.message}`);
  } finally {
    syncInProgress.delete(sharing.id);
    const current = events.find((item) => item.id === event.id && item.sharing?.id === sharing.id);
    if (current?.sharing.pending) scheduleSharedSync(current, syncRetryDelays.get(sharing.id));
  }
}

async function pollSharedEvent() {
  const event = activeEvent();
  const sharing = event?.sharing;
  if (!sharing?.token || sharing.pending || syncInProgress.has(sharing.id)) return;
  try {
    const response = await fetch(`/api/shared-events/${encodeURIComponent(sharing.id)}`, {
      headers: { Authorization: "Bearer " + sharing.token },
      cache: "no-store",
    });
    if (response.status === 404 || response.status === 410) {
      delete event.sharing;
      saveLocalEvents();
      renderEvents();
      notify("Freigabe beendet. Dieses Event ist jetzt lokal gespeichert.");
      return;
    }
    if (!response.ok) return;
    const result = await response.json();
    if (sharing.pending || result.revision <= sharing.revision) return;
    const updated = {
      ...result.event,
      id: event.id,
      personConsents: result.personConsents ?? event.personConsents ?? [],
      sharing: { ...sharing, revision: result.revision, pending: false, conflict: false },
    };
    const index = events.findIndex((item) => item.id === event.id);
    if (index < 0) return;
    events[index] = updated;
    saveLocalEvents();
    renderEvents();
    notify("Eventdaten wurden synchronisiert.");
  } catch {
    // Keep the last saved event visible while offline.
  }
}

async function resolveSharedConflict(event, revision) {
  const sharing = event.sharing;
  const response = await fetch(`/api/shared-events/${encodeURIComponent(sharing.id)}`, {
    headers: { Authorization: "Bearer " + sharing.token },
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Die aktuelle Version konnte nicht geladen werden.");
  const latest = await response.json();
  if (!events.includes(event)) return;
  const conflictCopy = {
    ...getSharedEventData(event),
    id: makeId("conflict"),
    name: `${event.name} (Konfliktkopie)`.slice(0, 64),
    status: "planned",
  };
  events.unshift(conflictCopy);
  const updated = {
    ...latest.event,
    id: event.id,
    personConsents: latest.personConsents ?? event.personConsents ?? [],
    sharing: { ...sharing, revision: latest.revision ?? revision, pending: false, conflict: false },
  };
  events[events.indexOf(event)] = updated;
  saveLocalEvents();
  renderEvents();
  notify("Gleichzeitige Änderungen erkannt. Deine Version liegt als lokale Konfliktkopie vor.");
}

function makeSharedLink(id, mode, token) {
  const url = new URL(location.href);
  url.searchParams.set("shared", id);
  url.hash = `${mode}=${token}`;
  return url.href;
}

function showShareDialog(sharing) {
  garminTokenRequestGeneration += 1;
  $("#viewer-link").value = makeSharedLink(sharing.id, "view", sharing.viewerToken);
  $("#editor-link").value = makeSharedLink(sharing.id, "edit", sharing.editorToken);
  const participantSelect = $("#garmin-participant");
  participantSelect.replaceChildren(...activeEvent().participants.map((participant) => {
    const option = document.createElement("option");
    option.value = participant.id;
    option.textContent = participant.name;
    return option;
  }));
  participantSelect.disabled = participantSelect.options.length === 0;
  $("#create-garmin-token").disabled = participantSelect.disabled;
  $("#revoke-garmin-token").disabled = participantSelect.disabled;
  $("#garmin-endpoint").value = `${location.origin}/api/shared-events/${encodeURIComponent(sharing.id)}/garmin-position`;
  $("#garmin-token").value = "";
  elements.shareDialog.showModal();
}

async function updateGarminToken(method) {
  const event = activeEvent();
  const sharing = event?.sharing;
  const participantId = $("#garmin-participant").value;
  if (sharing?.role !== "owner" || !participantId) {
    notify("Teile zuerst das Event und wähle eine teilnehmende Person aus.");
    return;
  }
  const requestGeneration = ++garminTokenRequestGeneration;
  const isCurrentRequest = () => requestGeneration === garminTokenRequestGeneration
    && activeEvent()?.id === event.id
    && activeEvent()?.sharing?.id === sharing.id
    && $("#garmin-participant").value === participantId;
  try {
    const response = await fetch(`/api/shared-events/${encodeURIComponent(sharing.id)}/garmin-token`, {
      method,
      headers: {
        Authorization: "Bearer " + (sharing.ownerToken ?? sharing.token),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ participantId }),
    });
    if (!isCurrentRequest()) return;
    if (response.status === 404 && method === "DELETE") {
      notify("Für diese Person ist kein Garmin-Token aktiv.");
      return;
    }
    if (!response.ok) {
      const result = await response.json();
      if (!isCurrentRequest()) return;
      throw new Error(result.error ?? "Garmin-Zugriff konnte nicht geändert werden.");
    }
    const result = method === "POST" ? await response.json() : null;
    if (!isCurrentRequest()) return;
    $("#garmin-token").value = result?.token ?? "";
    notify(method === "POST"
      ? "Garmin-Token erstellt. Kopiere ihn jetzt in die Connect-IQ-Einstellungen."
      : "Garmin-Token widerrufen.");
  } catch (error) {
    if (isCurrentRequest()) notify(`Garmin-Zugriff fehlgeschlagen: ${error.message}`);
  }
}

async function shareEvent() {
  const event = activeEvent();
  if (!canEditEvent(event)) return;
  if (event.sharing?.role === "owner" && event.sharing.viewerToken && event.sharing.editorToken) {
    showShareDialog(event.sharing);
    return;
  }
  try {
    const sharedData = getSharedEventData(event);
    const consentSnapshot = event.personConsents ?? [];
    const snapshot = JSON.stringify({ event: sharedData, personConsents: consentSnapshot });
    const participantIds = new Set(sharedData.participants.map((participant) => participant.id));
    people = readStoredPeople();
    for (const person of people.filter((item) => participantIds.has(item.id))) {
      await registerPerson(person);
    }
    const response = await fetch("/api/shared-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event: sharedData,
        personTokens: personTokens({ ...sharedData, personConsents: consentSnapshot }),
        personConsents: consentSnapshot,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Freigabe konnte nicht erstellt werden.");
    event.sharing = {
      id: result.id,
      role: "owner",
      token: result.ownerToken,
      viewerToken: result.viewerToken,
      editorToken: result.editorToken,
      ownerToken: result.ownerToken,
      revision: result.revision,
      pending: false,
      generation: 0,
    };
    if (JSON.stringify({ event: getSharedEventData(event), personConsents: event.personConsents ?? [] }) !== snapshot) {
      event.sharing.pending = true;
      event.sharing.generation = 1;
    }
    saveLocalEvents();
    renderEvents();
    if (event.sharing.pending) scheduleSharedSync(event, 0);
    showShareDialog(event.sharing);
  } catch (error) {
    notify(`Freigabe fehlgeschlagen: ${error.message}`);
  }
}

async function loadSharedEventFromLink() {
  const id = new URLSearchParams(location.search).get("shared");
  const link = new URLSearchParams(location.hash.slice(1));
  const role = link.has("edit") ? "editor" : link.has("view") ? "viewer" : null;
  const token = link.get(role === "editor" ? "edit" : "view");
  if (!id && !token) return;
  if (!id || !role || !/^[a-f0-9-]{36}$/i.test(id) || !/^[a-f0-9]{64}$/i.test(token ?? "")) {
    notify("Der Freigabelink ist ungültig.");
    return;
  }
  try {
    const response = await fetch(`/api/shared-events/${encodeURIComponent(id)}`, {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store",
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Event nicht verfügbar.");
    const previous = events.find((event) => event.sharing?.id === id);
    const previousOwner = previous?.sharing?.role === "owner";
    const keepPending = previous?.sharing?.pending
      && previous.sharing.revision === result.revision
      && (role === "editor" || previousOwner);
    const pendingConflict = previous?.sharing?.pending && !keepPending;
    if (pendingConflict) {
      events.unshift({
        ...getSharedEventData(previous),
        id: makeId("conflict"),
        name: `${previous.name} (Konfliktkopie)`.slice(0, 64),
        status: "planned",
      });
    }
    const latestEvent = keepPending ? previous : result.event;
    const shared = {
      ...latestEvent,
      id: previous?.id ?? makeId("shared"),
      personConsents: keepPending
        ? previous.personConsents ?? []
        : result.personConsents ?? previous?.personConsents ?? [],
      sharing: {
        ...(previousOwner ? previous.sharing : {}),
        id,
        token: previousOwner ? (previous.sharing.ownerToken ?? previous.sharing.token) : token,
        role: previousOwner ? "owner" : role,
        revision: result.revision,
        pending: Boolean(keepPending),
        generation: previous?.sharing?.generation ?? 0,
      },
    };
    if (previous) events[events.indexOf(previous)] = shared;
    else events.unshift(shared);
    activeEventId = shared.id;
    saveLocalEvents();
    const cleanUrl = new URL(location.href);
    cleanUrl.searchParams.delete("shared");
    cleanUrl.hash = "";
    history.replaceState(null, "", `${cleanUrl.pathname}${cleanUrl.search}`);
    renderEvents();
    focusEvent(shared);
    if (pendingConflict) {
      notify("Gleichzeitige Änderungen erkannt. Deine Version liegt als lokale Konfliktkopie vor.");
    } else {
      notify(shared.sharing.role === "viewer" ? "Geteiltes Event geöffnet (nur ansehen)." : "Geteiltes Event geöffnet. Änderungen werden synchronisiert.");
    }
  } catch (error) {
    notify(`Freigabelink konnte nicht geöffnet werden: ${error.message}`);
  }
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function renderEvents() {
  const selected = activeEvent();
  elements.eventSelect.replaceChildren();
  for (const event of events) {
    const option = document.createElement("option");
    option.value = event.id;
    option.textContent = event.name;
    option.selected = event.id === selected.id;
    elements.eventSelect.append(option);
  }
  elements.eventName.textContent = selected.name;
  const statusText = selected.status === "live"
    ? "Live"
    : selected.status === "completed" ? "Abgeschlossen" : "Geplant";
  elements.eventStatus.textContent = selected.sharing?.role === "viewer" ? `${statusText} · Nur ansehen` : statusText;
  elements.statusDot.className = `status-dot${selected.status === "live" ? "" : ` ${selected.status}`}`;
  elements.statusButton.textContent = selected.status === "live" ? "Beenden" : selected.status === "completed" ? "Fortsetzen" : "Starten";
  const readOnly = !canEditEvent(selected);
  $("#share-event .button-label").textContent = selected.sharing?.role === "owner" ? "Links" : "Teilen";
  elements.statusButton.disabled = readOnly;
  $("#add-participant").disabled = readOnly;
  $("#route-mode").disabled = readOnly;
  $("#poi-mode").disabled = readOnly;
  $("#import-track").disabled = readOnly;
  $("#location-button").disabled = readOnly;
  $("#location-button").title = positionWatchId === null ? "Eigene Position live teilen" : "Standortfreigabe beenden";
  $("#location-button").setAttribute("aria-label", positionWatchId === null ? "Eigene Position live teilen" : "Standortfreigabe beenden");
  $("#share-event").disabled = readOnly;
  $("#location-button .button-label").textContent = positionWatchId === null ? "Mein Standort" : "Teilen beenden";
  elements.participantCount.textContent = String(selected.participants.length);
  const routeLength = (selected.route ?? []).reduce(
    (total, point, index, route) => index ? total + distanceKm(route[index - 1], point) : total,
    0,
  );
  elements.routeDistance.textContent = formattedDistance(routeLength);

  const participantRows = selected.participants.map((participant) => {
    const row = makeElement("div", "participant-row");
    const avatar = makeElement("span", "avatar", participant.name.slice(0, 1).toUpperCase());
    avatar.style.backgroundColor = safeColor(participant.color);
    row.append(avatar);

    const info = makeElement("span", "person-info");
    info.append(makeElement("strong", "", participant.name));
    const pace = Number(participant.paceKmh);
    info.append(makeElement("small", "", `${Number.isFinite(pace) ? pace.toFixed(1) : "–"} km/h · ${isCoordinate(participant.position) ? "Standort aktiv" : "Noch kein Standort"}`));
    row.append(info);
    if (isCoordinate(participant.position)) row.append(makeElement("i", "person-live"));

    const updateButton = makeElement("button", "row-action", "＋");
    updateButton.type = "button";
    updateButton.title = `Position von ${participant.name} aktualisieren`;
    updateButton.setAttribute("aria-label", updateButton.title);
    updateButton.disabled = readOnly;
    updateButton.addEventListener("click", () => openPositionDialog(participant));
    row.append(updateButton);
    if (people.some((person) => person.id === participant.id)) {
      const editButton = makeElement("button", "row-action", "✎");
      editButton.type = "button";
      editButton.title = `${participant.name} bearbeiten`;
      editButton.setAttribute("aria-label", editButton.title);
      editButton.disabled = readOnly;
      editButton.addEventListener("click", () => openPersonDialog(participant.id));
      row.append(editButton);
    }
    return row;
  });
  elements.participantList.replaceChildren(...participantRows);

  const poiRows = selected.pois.map((poi) => {
    const row = makeElement("div", "poi-row");
    row.tabIndex = 0;
    const typeLabel = poi.type === "finish" ? "Ziel" : poi.type === "checkpoint" ? "Zwischenziel" : "Verpflegung";
    const icon = makeElement("span", `poi-icon${poi.type === "finish" ? " finish" : ""}`, poi.type === "finish" ? "⚑" : poi.type === "checkpoint" ? "◆" : "＋");
    const info = makeElement("span", "poi-info");
    info.append(makeElement("strong", "", poi.name));
    info.append(makeElement("small", "", typeLabel));
    row.append(icon, info);
    row.addEventListener("click", () => showPoiDetails(poi));
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") showPoiDetails(poi);
    });
    return row;
  });
  elements.poiList.replaceChildren(...poiRows);
  renderMap();
}

function addLayers() {
  if (!map.getSource("grouptrack-terrain")) {
    map.addSource("grouptrack-terrain", {
      type: "raster-dem",
      tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
      tileSize: 256,
      encoding: "terrarium",
      maxzoom: 15,
      attribution: "Mapzen Terrain",
    });
    map.addLayer({
      id: "grouptrack-hillshade",
      type: "hillshade",
      source: "grouptrack-terrain",
      paint: {
        "hillshade-shadow-color": "#4b5d50",
        "hillshade-highlight-color": "#f4f6ef",
        "hillshade-exaggeration": 0.42,
      },
    });
    map.setTerrain({ source: "grouptrack-terrain", exaggeration: 2 });
  }
  if (!map.getSource("planned-route")) {
    map.addSource("planned-route", { type: "geojson", data: emptyFeatureCollection() });
    map.addLayer({
      id: "planned-route-casing",
      type: "line",
      source: "planned-route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#ffffff", "line-width": 9, "line-opacity": 0.8 },
    });
    map.addLayer({
      id: "planned-route-line",
      type: "line",
      source: "planned-route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#416e51", "line-width": 5, "line-dasharray": [1.1, 0.8] },
    });
  }

  const style = map.getStyle();
  if (style.sources?.openmaptiles && !map.getLayer("grouptrack-3d-buildings")) {
    const labelLayer = style.layers?.find((layer) => layer.type === "symbol" && layer.layout?.["text-field"]);
    map.addLayer({
      id: "grouptrack-3d-buildings",
      source: "openmaptiles",
      "source-layer": "building",
      type: "fill-extrusion",
      minzoom: 14,
      filter: ["all", ["!=", ["get", "hide_3d"], true], ["!=", ["get", "render_height"], null]],
      paint: {
        "fill-extrusion-color": ["interpolate", ["linear"], ["get", "render_height"], 0, "#e4e6dc", 40, "#b8c5b1", 100, "#92a994"],
        "fill-extrusion-height": ["coalesce", ["get", "render_height"], 0],
        "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
        "fill-extrusion-opacity": 0.72,
      },
    }, labelLayer?.id);
  }
  mapReady = true;
  renderMap();
  focusEvent(activeEvent());
}

function emptyFeatureCollection() {
  return { type: "FeatureCollection", features: [] };
}

function routeFeature(route) {
  return route?.length >= 2
    ? { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: route } }
    : emptyFeatureCollection();
}

function removeTrackLayers() {
  if (!mapReady) return;
  for (const layer of map.getStyle().layers ?? []) {
    if (layer.id.startsWith("person-track-")) map.removeLayer(layer.id);
  }
  for (const id of Object.keys(map.getStyle().sources ?? {})) {
    if (id.startsWith("person-track-")) map.removeSource(id);
  }
}

function renderMap() {
  if (!mapReady || !map?.getStyle()) return;
  const event = activeEvent();
  if (!event) return;
  map.getSource("planned-route")?.setData(routeFeature(event.route));
  scheduleElevationProfile(event.route);
  removeTrackLayers();

  for (const participant of event.participants) {
    const track = (participant.track ?? []).filter(isCoordinate);
    if (track.length < 2) continue;
    const sourceId = `person-track-${participant.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    map.addSource(sourceId, { type: "geojson", data: routeFeature(track) });
    map.addLayer({
      id: sourceId,
      type: "line",
      source: sourceId,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": safeColor(participant.color), "line-width": 4, "line-opacity": 0.85 },
    });
  }

  for (const marker of markers) marker.remove();
  markers = [];
  for (const participant of event.participants) {
    if (!isCoordinate(participant.position)) continue;
    const markerElement = makeElement("button", "person-marker", participant.name.slice(0, 1).toUpperCase());
    markerElement.type = "button";
    markerElement.style.backgroundColor = safeColor(participant.color);
    const rgb = safeColor(participant.color).slice(1).match(/../g).map((component) => {
      const value = parseInt(component, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    markerElement.style.color = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.179 ? "#000" : "#fff";
    markerElement.setAttribute("aria-label", `Standort von ${participant.name} und Ankunftszeiten anzeigen`);
    markerElement.addEventListener("click", (clickEvent) => {
      clickEvent.stopPropagation();
      showParticipantDetails(participant);
    });
    markers.push(new maplibregl.Marker({ element: markerElement, anchor: "center" })
      .setLngLat(participant.position)
      .addTo(map));
  }
  const poiIcons = { water: "+", checkpoint: "◆", finish: "⚑" };
  for (const poi of event.pois) {
    if (!isCoordinate(poi.coordinates)) continue;
    const markerElement = makeElement("button", `poi-marker ${poi.type ?? "water"}`, poiIcons[poi.type] ?? "+");
    markerElement.type = "button";
    markerElement.setAttribute("aria-label", `${poi.name}: erwartete Ankunft anzeigen`);
    markerElement.addEventListener("click", (clickEvent) => {
      clickEvent.stopPropagation();
      showPoiDetails(poi);
    });
    markers.push(new maplibregl.Marker({ element: markerElement, anchor: "center" })
      .setLngLat(poi.coordinates)
      .addTo(map));
  }
}

function focusEvent(event) {
  if (!mapReady || !event) return;
  const coordinates = [
    ...(event.route ?? []),
    ...(event.pois ?? []).map((poi) => poi.coordinates),
    ...(event.participants ?? []).map((person) => person.position),
  ].filter(isCoordinate);
  if (coordinates.length === 0) return;
  if (coordinates.length === 1) {
    map.easeTo({ center: coordinates[0], zoom: Math.max(map.getZoom(), 14), duration: 600 });
    return;
  }
  const bounds = coordinates.reduce(
    (current, coordinate) => current.extend(coordinate),
    new maplibregl.LngLatBounds(coordinates[0], coordinates[0]),
  );
  map.fitBounds(bounds, { padding: 85, maxZoom: 14, duration: 600, pitch: 60 });
}

function setMapMode(mode) {
  if (mode && !canEditEvent()) return;
  mapMode = mapMode === mode ? null : mode;
  $("#route-mode").classList.toggle("active", mapMode === "route");
  $("#poi-mode").classList.toggle("active", mapMode === "poi");
  elements.mapHint.hidden = !mapMode;
  elements.mapHint.textContent = mapMode === "route"
    ? "Klicke auf die Karte, um Streckenpunkte hinzuzufügen. Esc beendet."
    : mapMode === "poi" ? "Klicke auf die Karte, um einen POI zu platzieren. Esc beendet." : "";
  if (map) map.getCanvas().style.cursor = mapMode ? "crosshair" : "";
}

function openPositionDialog(participant) {
  pendingPositionEventId = activeEvent().id;
  $("#position-person-id").value = participant.id;
  $("#position-person-name").textContent = participant.name;
  const [longitude, latitude] = isCoordinate(participant.position) ? participant.position : DEFAULT_CENTER;
  $("#position-longitude").value = longitude;
  $("#position-latitude").value = latitude;
  elements.positionDialog.showModal();
}

function showDetails(title, subtitle, items) {
  const heading = makeElement("div", "details-heading");
  const text = makeElement("div");
  text.append(makeElement("h3", "", title), makeElement("p", "", subtitle));
  const closeButton = makeElement("button", "icon-button", "×");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Details schließen");
  closeButton.addEventListener("click", () => { elements.mapDetails.hidden = true; });
  heading.append(text, closeButton);
  const list = items.map((item) => {
    const row = makeElement("div", "detail-item");
    row.append(makeElement("strong", "", item.title), makeElement("small", "", item.description));
    return row;
  });
  elements.mapDetails.replaceChildren(heading, ...list);
  elements.mapDetails.hidden = false;
}

function showParticipantDetails(participant) {
  const event = activeEvent();
  const items = event.pois.map((poi) => {
    const arrival = estimateArrival(participant.position, poi.coordinates, participant.paceKmh);
    return {
      title: poi.name,
      description: `${isCoordinate(participant.position) ? formattedDistance(distanceKm(participant.position, poi.coordinates)) : "Position fehlt"} · Ankunft ca. ${arrival ? formatArrival(arrival) : "–"}`,
    };
  });
  showDetails(participant.name, `${Number(participant.paceKmh).toFixed(1)} km/h · Live-Position`, items.length ? items : [{ title: "Noch keine POIs", description: "Füge Versorgungsstellen oder Ziele zur Karte hinzu." }]);
}

function showPoiDetails(poi) {
  const people = activeEvent().participants.filter((participant) => isCoordinate(participant.position));
  const items = people.map((participant) => {
    const arrival = estimateArrival(participant.position, poi.coordinates, participant.paceKmh);
    return {
      title: participant.name,
      description: `${formattedDistance(distanceKm(participant.position, poi.coordinates))} · Ankunft ca. ${arrival ? formatArrival(arrival) : "–"}`,
    };
  });
  showDetails(poi.name, "Voraussichtliche Ankunft nach Luftlinie", items.length ? items : [{ title: "Noch keine Live-Positionen", description: "Ankunftszeiten werden angezeigt, sobald Personen eine Position teilen." }]);
}

function appendPosition(participant, coordinate) {
  if (!isCoordinate(coordinate)) return;
  participant.position = coordinate.map(Number);
  participant.track ??= [];
  const last = participant.track.at(-1);
  if (!last || distanceKm(last, participant.position) > 0.005) participant.track.push(participant.position);
  if (participant.track.length > 10_000) participant.track = participant.track.slice(-10_000);
}

function stopLocationTracking() {
  if (positionWatchId !== null) navigator.geolocation.clearWatch(positionWatchId);
  positionWatchId = null;
  renderEvents();
}

function toggleLocationTracking() {
  if (positionWatchId !== null) {
    stopLocationTracking();
    notify("Standortfreigabe beendet.");
    return;
  }
  if (!canEditEvent()) return;
  if (!navigator.geolocation) {
    notify("Dieser Browser unterstützt keine Standortfreigabe.");
    return;
  }
  const targetEventId = activeEvent().id;
  positionWatchId = navigator.geolocation.watchPosition(
    ({ coords }) => {
      const targetEvent = events.find((event) => event.id === targetEventId);
      if (!targetEvent || !canEditEvent(targetEvent)) {
        stopLocationTracking();
        return;
      }
      const isFirstPosition = addSelfLocation([coords.longitude, coords.latitude], targetEvent);
      if (isFirstPosition) notify("Standortfreigabe aktiv. Zum Beenden erneut auf den Standort-Button tippen.");
    },
    (error) => {
      stopLocationTracking();
      notify(error.code === error.PERMISSION_DENIED
        ? "Die Standortfreigabe wurde nicht erteilt."
        : "Der Standort konnte nicht ermittelt werden.");
    },
    { enableHighAccuracy: true, timeout: 15_000, maximumAge: 2_000 },
  );
  renderEvents();
}

function getCurrentLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Dieser Browser unterstützt keine Standortfreigabe."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve([coords.longitude, coords.latitude]),
      (error) => reject(new Error(error.code === error.PERMISSION_DENIED
        ? "Die Standortfreigabe wurde nicht erteilt."
        : "Der Standort konnte nicht ermittelt werden.")),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 15_000 },
    );
  });
}

function addSelfLocation(coordinate, event = activeEvent()) {
  let participantId = selfParticipantIds.get(event.id);
  if (!participantId) {
    const key = `grouptrack.selfParticipant.${event.id}`;
    try {
      participantId = localStorage.getItem(key) || makeId("participant");
      localStorage.setItem(key, participantId);
    } catch {
      participantId ??= makeId("participant");
    }
    selfParticipantIds.set(event.id, participantId);
  }
  const isNew = !event.participants.some((person) => person.id === participantId);
  let participant = event.participants.find((person) => person.id === participantId);
  if (!participant) {
    participant = { id: participantId, name: "Du", color: "#6674ce", paceKmh: 5, position: coordinate, track: [] };
    event.participants.push(participant);
  }
  appendPosition(participant, coordinate);
  persist(event);
  renderEvents();
  if (isNew) map?.easeTo({ center: coordinate, zoom: Math.max(map.getZoom(), 14), duration: 700 });
  return isNew;
}

function populatePersonSelect(selectedId = "") {
  const select = $("#person-select");
  const options = [new Option("Neue Person", ""), ...people.map((person) => new Option(person.name, person.id))];
  select.replaceChildren(...options);
  select.value = selectedId;
}

function selectPerson() {
  const selectedId = $("#person-select").value;
  const targetEvent = events.find((item) => item.id === personDialogEventId);
  const person = targetEvent?.participants
    .find((item) => item.id === selectedId) ?? people.find((item) => item.id === selectedId);
  $("#person-name").value = person?.name ?? "";
  $("#person-pace").value = person?.paceKmh ?? 8;
  $("#person-color").value = person?.color ?? "#6178e5";
  $("#person-location").value = "none";
  $("#person-garmin-consent").checked = Boolean(targetEvent?.personConsents?.includes(selectedId));
  $("#person-token").value = "";
  $("#person-feedback").textContent = "";
}

function openPersonDialog(id = "") {
  if (peopleLoadError) {
    notify("Personenliste konnte nicht geladen werden; Änderungen sind nicht möglich.");
    return;
  }
  personDialogEventId = activeEvent().id;
  populatePersonSelect(id);
  selectPerson();
  $("#person-endpoint").value = `${location.origin}/api/garmin-position`;
  elements.participantDialog.showModal();
}

async function savePersonFromForm() {
  const targetEvent = events.find((item) => item.id === personDialogEventId);
  if (!targetEvent || !canEditEvent(targetEvent)) throw new Error("Event kann nicht bearbeitet werden.");
  if (!$("#participant-form").reportValidity()) return null;
  const name = $("#person-name").value.trim();
  if (!name) throw new Error("Bitte einen Namen eingeben.");
  const paceKmh = Number($("#person-pace").value);
  const color = safeColor($("#person-color").value);
  const locationChoice = $("#person-location").value;
  const oldPerson = people.find((person) => person.id === $("#person-select").value);
  const createPersonId = () => {
    if (crypto.randomUUID) return `participant-${crypto.randomUUID()}`;
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `participant-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  const person = {
    id: oldPerson?.id ?? createPersonId(),
    name, color, paceKmh,
    ownerToken: oldPerson?.ownerToken ?? makeSecret(),
  };
  let coordinate;
  if (locationChoice === "gps") {
    coordinate = await getCurrentLocation();
  } else if (locationChoice === "map") {
    coordinate = map?.getCenter().toArray() ?? DEFAULT_CENTER;
  }
  if (!elements.participantDialog.open || personDialogEventId !== targetEvent.id) return null;
  if (!events.includes(targetEvent)) throw new Error("Das Event wurde zwischenzeitlich aktualisiert. Bitte erneut speichern.");
  await updateStoredPeople((latest) => {
    const storedPerson = latest.find((item) => item.id === person.id);
    return [
      ...latest.filter((item) => item.id !== person.id),
      { ...person, ownerToken: storedPerson?.ownerToken ?? person.ownerToken },
    ];
  });
  Object.assign(person, people.find((item) => item.id === person.id));
  if (targetEvent.sharing) await registerPerson(person);
  if (!elements.participantDialog.open || personDialogEventId !== targetEvent.id || !events.includes(targetEvent)) {
    throw new Error("Das Event wurde zwischenzeitlich aktualisiert. Bitte erneut speichern.");
  }
  const grantsConsent = $("#person-garmin-consent").checked;
  if (targetEvent.sharing && !grantsConsent) {
    const previousRevision = targetEvent.sharing.revision;
    const response = await fetch(
      `/api/shared-events/${encodeURIComponent(targetEvent.sharing.id)}/person-consents/${encodeURIComponent(person.id)}`,
      {
        method: "DELETE",
        headers: {
          Authorization: "Bearer " + targetEvent.sharing.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ownerToken: person.ownerToken }),
        keepalive: true,
      },
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "Personenfreigabe konnte nicht widerrufen werden.");
    const currentTarget = events.find((item) => item.id === targetEvent.id && item.sharing?.id === targetEvent.sharing.id);
    if (currentTarget !== targetEvent) {
      throw new Error("Das Event wurde zwischenzeitlich aktualisiert. Bitte erneut speichern.");
    }
    const currentRevision = currentTarget.sharing.revision ?? previousRevision;
    if (result.changed && result.revision === currentRevision + 1) {
      currentTarget.sharing.revision = result.revision;
    }
  }
  let participant = targetEvent.participants.find((item) => item.id === person.id);
  if (!participant) {
    participant = { id: person.id, position: null, track: [] };
    targetEvent.participants.push(participant);
  }
  targetEvent.personConsents = targetEvent.personConsents ?? [];
  targetEvent.personConsents = grantsConsent
    ? [...new Set([...targetEvent.personConsents, person.id])]
    : targetEvent.personConsents.filter((id) => id !== person.id);
  Object.assign(participant, { name, color, paceKmh });
  if (coordinate) appendPosition(participant, coordinate);
  persist(targetEvent);
  renderEvents();
  populatePersonSelect(person.id);
  $("#person-location").value = "none";
  return person;
}

async function updatePersonToken(method) {
  if (personDialogBusy) return;
  const targetEventId = personDialogEventId;
  personDialogBusy = true;
  $("#create-person-token").disabled = true;
  $("#revoke-person-token").disabled = true;
  $("#person-select").disabled = true;
  $("#person-feedback").textContent = "";
  try {
    if (method === "DELETE") people = readStoredPeople();
    const person = method === "DELETE"
      ? people.find((item) => item.id === $("#person-select").value)
      : await savePersonFromForm();
    if (!person) {
      if (method === "DELETE") throw new Error("Für diese Person ist kein Token aktiv.");
      return;
    }
    if (method === "POST") {
      await registerPerson(person);
      for (const event of events) {
        if (event.personConsents?.includes(person.id)
          && event.participants.some((item) => item.id === person.id)
          && canEditEvent(event)) {
          persist(event);
        }
      }
    }
    const response = await fetch(`/api/people/${encodeURIComponent(person.id)}/token`, {
      method,
      headers: { Authorization: `Bearer ${person.ownerToken}` },
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error ?? "Token konnte nicht geändert werden.");
    }
    const result = method === "POST" ? await response.json() : null;
    if (elements.participantDialog.open && $("#person-select").value === person.id) {
      $("#person-token").value = result?.token ?? "";
    }
    $("#person-feedback").textContent = method === "POST" ? "Token erstellt. Kopiere ihn jetzt." : "Token widerrufen.";
  } catch (error) {
    $("#person-feedback").textContent = `Personenzugang: ${error.message}`;
  } finally {
    personDialogBusy = false;
    $("#create-person-token").disabled = false;
    $("#revoke-person-token").disabled = false;
    $("#person-select").disabled = false;
  }
}

function createNewEvent(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const name = $("#event-name").value.trim();
  const created = createEvent(name);
  const selectedDate = $("#event-date").value;
  if (selectedDate) created.startsAt = new Date(`${selectedDate}T09:00:00`).toISOString();
  events.unshift(created);
  activeEventId = created.id;
  persist();
  renderEvents();
  elements.mapDetails.hidden = true;
  focusEvent(created);
  form.reset();
  elements.eventDialog.close();
  notify("Event angelegt. Zeichne jetzt eine Strecke oder füge Personen hinzu.");
}

function addPoiAt(coordinate) {
  pendingPoiCoordinates = coordinate;
  pendingPoiEventId = activeEvent().id;
  $("#poi-name").value = "";
  elements.poiDialog.showModal();
  $("#poi-name").focus();
}

function scheduleElevationProfile(route) {
  clearTimeout(elevationProfileTimer);
  elevationProfileTimer = setTimeout(() => renderElevationProfile(route), 350);
}

async function renderElevationProfile(route) {
  const points = limitTrackPoints(route ?? [], 80);
  if (points.length < 2) {
    elements.elevationProfile.hidden = true;
    return;
  }
  elements.elevationProfile.hidden = false;
  elements.profileTitle.textContent = "Geplante Strecke";
  elements.profileChart.textContent = "Höhendaten werden geladen…";

  try {
    const elevations = await fetchElevations(points);
    renderElevationChart(points, elevations);
  } catch {
    elements.profileChart.textContent = "Höhenprofil momentan nicht verfügbar.";
    elements.profileStats.replaceChildren();
  }
}

async function fetchElevations(points) {
  const uncached = [];
  const uncachedKeys = [];
  for (const [longitude, latitude] of points) {
    const key = `${latitude.toFixed(5)},${longitude.toFixed(5)}`;
    if (!elevationCache.has(key)) {
      uncached.push([longitude, latitude]);
      uncachedKeys.push(key);
    }
  }
  if (uncached.length) {
    const latitudes = uncached.map(([, latitude]) => latitude).join(",");
    const longitudes = uncached.map(([longitude]) => longitude).join(",");
    const response = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${encodeURIComponent(latitudes)}&longitude=${encodeURIComponent(longitudes)}`);
    if (!response.ok) throw new Error("Elevation request failed");
    const result = await response.json();
    const elevations = Array.isArray(result.elevation) ? result.elevation : [];
    for (let index = 0; index < uncachedKeys.length; index += 1) {
      const elevation = Number(elevations[index]);
      elevationCache.set(uncachedKeys[index], Number.isFinite(elevation) ? elevation : 0);
    }
  }
  return points.map(([longitude, latitude]) => elevationCache.get(`${latitude.toFixed(5)},${longitude.toFixed(5)}`) ?? 0);
}

function renderElevationChart(points, elevations) {
  const width = 332;
  const height = 104;
  const padding = { top: 8, right: 4, bottom: 18, left: 32 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const minimum = Math.floor(Math.min(...elevations) / 50) * 50;
  const maximum = Math.ceil(Math.max(...elevations) / 50) * 50;
  const range = Math.max(maximum - minimum, 50);
  const distances = [0];
  for (let index = 1; index < points.length; index += 1) {
    distances.push(distances[index - 1] + distanceKm(points[index - 1], points[index]));
  }
  const totalDistance = distances.at(-1) ?? 0;
  const x = (distance) => padding.left + (totalDistance ? distance / totalDistance : 0) * chartWidth;
  const y = (elevation) => padding.top + (1 - (elevation - minimum) / range) * chartHeight;
  const line = elevations.map((elevation, index) => `${index === 0 ? "M" : "L"} ${x(distances[index]).toFixed(1)} ${y(elevation).toFixed(1)}`).join(" ");
  const area = `${line} L ${x(totalDistance).toFixed(1)} ${padding.top + chartHeight} L ${padding.left} ${padding.top + chartHeight} Z`;

  const middleElevation = minimum + range / 2;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Höhenprofil: ${Math.round(minimum)} bis ${Math.round(maximum)} Meter`);
  svg.innerHTML = `
    <line class="profile-grid" x1="${padding.left}" y1="${y(minimum)}" x2="${width - padding.right}" y2="${y(minimum)}"></line>
    <line class="profile-grid" x1="${padding.left}" y1="${y(middleElevation)}" x2="${width - padding.right}" y2="${y(middleElevation)}"></line>
    <line class="profile-grid" x1="${padding.left}" y1="${y(maximum)}" x2="${width - padding.right}" y2="${y(maximum)}"></line>
    <path class="profile-area" d="${area}"></path>
    <path class="profile-line" d="${line}"></path>
    <text x="${padding.left}" y="${height - 4}" fill="#87918a" font-size="8">0 km</text>
    <text x="${width - padding.right}" y="${height - 4}" fill="#87918a" font-size="8" text-anchor="end">${totalDistance.toFixed(1)} km</text>
    <text x="${padding.left - 5}" y="${y(maximum) + 3}" fill="#87918a" font-size="8" text-anchor="end">${Math.round(maximum)} m</text>
  `;
  elements.profileChart.replaceChildren(svg);

  let elevationGain = 0;
  let elevationLoss = 0;
  for (let index = 1; index < elevations.length; index += 1) {
    const difference = elevations[index] - elevations[index - 1];
    if (difference > 0) elevationGain += difference;
    if (difference < 0) elevationLoss += -difference;
  }
  const stats = [
    ["Strecke", `${totalDistance.toFixed(1)} km`],
    ["Aufstieg", `+${Math.round(elevationGain)} m`],
    ["Abstieg", `-${Math.round(elevationLoss)} m`],
    ["Hochpunkt", `${Math.round(maximum)} m`],
  ];
  elements.profileStats.replaceChildren(...stats.map(([label, value]) => {
    const item = makeElement("span", "profile-stat");
    item.append(makeElement("span", "", label), makeElement("strong", "", value));
    return item;
  }));
}

function flyover() {
  const event = activeEvent();
  const allPoints = event.status === "completed"
    ? event.participants.flatMap((participant) => participant.track ?? [])
    : event.route;
  const track = limitTrackPoints(allPoints, 200);
  if (track.length < 2) {
    notify("Für den Flyover werden mindestens zwei Streckenpunkte benötigt.");
    return;
  }
  map.fitBounds(track.reduce((bounds, point) => bounds.extend(point), new maplibregl.LngLatBounds(track[0], track[0])), { padding: 90, pitch: 55, duration: 1000 });
  let index = 0;
  const moveNext = () => {
    if (index >= track.length) return;
    map.easeTo({ center: track[index], zoom: Math.max(map.getZoom(), 15), pitch: 55, bearing: (index * 24) % 360, duration: 1200, essential: true });
    index += 1;
    if (index < track.length) setTimeout(moveNext, 1250);
  };
  setTimeout(moveNext, 850);
}

function exportEvent() {
  const payload = JSON.stringify({ format: "grouptrack-event-v1", event: getSharedEventData(activeEvent()) }, null, 2);
  const url = URL.createObjectURL(new Blob([payload], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${activeEvent().name.trim().replace(/[^a-zA-Z0-9_-]+/g, "-") || "grouptrack-event"}.grouptrack.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify("Eventdatei erstellt. Teile die Datei sicher mit deiner Gruppe.");
}

function importEventData(data) {
  const imported = data?.event;
  if (data?.format !== "grouptrack-event-v1" || !imported || typeof imported.name !== "string"
    || !Array.isArray(imported.participants) || !Array.isArray(imported.pois) || !Array.isArray(imported.route)) {
    return false;
  }
  const copy = {
    id: makeId("event"),
    name: `${imported.name} (Import)`.slice(0, 64),
    status: imported.status === "completed" ? "completed" : imported.status === "live" ? "live" : "planned",
    createdAt: new Date().toISOString(),
    route: limitTrackPoints(imported.route),
    pois: imported.pois.filter((poi) => poi && typeof poi.name === "string" && isCoordinate(poi.coordinates)).slice(0, 500)
      .map((poi) => ({ id: makeId("poi"), name: poi.name.slice(0, 48), type: ["water", "checkpoint", "finish"].includes(poi.type) ? poi.type : "water", coordinates: poi.coordinates.map(Number) })),
    participants: imported.participants.filter((person) => person && typeof person.name === "string").slice(0, 100)
      .map((person) => ({
        id: makeId("participant"),
        name: person.name.slice(0, 48),
        color: safeColor(person.color),
        paceKmh: Number.isFinite(Number(person.paceKmh)) && Number(person.paceKmh) > 0 ? Math.min(Number(person.paceKmh), 40) : 5,
        position: isCoordinate(person.position) ? person.position.map(Number) : null,
        track: limitTrackPoints(person.track),
      })),
  };
  events.unshift(copy);
  activeEventId = copy.id;
  persist();
  renderEvents();
  focusEvent(copy);
  notify("Eventdatei importiert. Personen können das Event ebenfalls in ihre Kopie importieren.");
  return true;
}

function handleMapClick(event) {
  if (!mapMode) {
    elements.mapDetails.hidden = true;
    return;
  }
  if (!canEditEvent()) {
    setMapMode(null);
    return;
  }
  const coordinate = [event.lngLat.lng, event.lngLat.lat];
  if (!isCoordinate(coordinate)) return;
  if (mapMode === "route") {
    activeEvent().route.push(coordinate);
    persist();
    renderEvents();
    notify("Streckenpunkt hinzugefügt.");
  } else {
    addPoiAt(coordinate);
  }
}

function initializeMap() {
  map = new maplibregl.Map({
    container: elements.map,
    style: "https://tiles.openfreemap.org/styles/liberty",
    center: DEFAULT_CENTER,
    zoom: 12.5,
    pitch: 50,
    bearing: -12,
    maxPitch: 70,
    attributionControl: true,
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
  map.on("load", addLayers);
  map.on("click", handleMapClick);
  map.on("error", (error) => {
    if (!mapReady) notify("Karte nicht erreichbar. Prüfe die Internetverbindung.");
    console.warn("Kartenfehler", error.error?.message ?? error.message);
  });
}

elements.eventSelect.addEventListener("change", (event) => {
  if (positionWatchId !== null) stopLocationTracking();
  activeEventId = event.target.value;
  elements.mapDetails.hidden = true;
  renderEvents();
  focusEvent(activeEvent());
});
$("#new-event").addEventListener("click", () => elements.eventDialog.showModal());
$("#add-participant").addEventListener("click", () => openPersonDialog());
$("#person-select").addEventListener("change", selectPerson);
$("#create-person-token").addEventListener("click", () => updatePersonToken("POST"));
$("#revoke-person-token").addEventListener("click", () => updatePersonToken("DELETE"));
$("#participant-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (personDialogBusy) return;
  personDialogBusy = true;
  $("#person-select").disabled = true;
  try {
    if (await savePersonFromForm()) elements.participantDialog.close();
  } catch (error) {
    $("#person-feedback").textContent = `Person konnte nicht gespeichert werden: ${error.message}`;
  } finally {
    personDialogBusy = false;
    $("#person-select").disabled = false;
  }
});
$("#event-form").addEventListener("submit", createNewEvent);
$("#poi-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const targetEvent = events.find((item) => item.id === pendingPoiEventId);
  if (!pendingPoiCoordinates || !canEditEvent(targetEvent)) return;
  const form = event.currentTarget;
  targetEvent.pois.push({
    id: makeId("poi"),
    name: $("#poi-name").value.trim(),
    type: $("#poi-type").value,
    coordinates: pendingPoiCoordinates,
  });
  persist(targetEvent);
  renderEvents();
  elements.poiDialog.close();
  pendingPoiCoordinates = null;
  pendingPoiEventId = null;
});
$("#position-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const targetEvent = events.find((item) => item.id === pendingPositionEventId);
  if (!canEditEvent(targetEvent)) return;
  const person = targetEvent?.participants.find((participant) => participant.id === $("#position-person-id").value);
  const coordinate = [Number($("#position-longitude").value), Number($("#position-latitude").value)];
  if (!person || !isCoordinate(coordinate)) {
    notify("Bitte gültige Koordinaten eingeben.");
    return;
  }
  appendPosition(person, coordinate);
  persist(targetEvent);
  renderEvents();
  elements.positionDialog.close();
});
$("#route-mode").addEventListener("click", () => setMapMode("route"));
$("#poi-mode").addEventListener("click", () => setMapMode("poi"));
$("#location-button").addEventListener("click", toggleLocationTracking);
$("#flyover-button").addEventListener("click", flyover);
$("#terrain-button").addEventListener("click", () => {
  terrainEnabled = !terrainEnabled;
  if (terrainEnabled) {
    map.setTerrain({ source: "grouptrack-terrain", exaggeration: 2 });
  } else {
    map.setTerrain(null);
  }
  elements.terrainButton.setAttribute("aria-pressed", String(terrainEnabled));
  elements.terrainButton.classList.toggle("active", terrainEnabled);
  notify(terrainEnabled ? "3D-Gelände aktiviert." : "3D-Gelände ausgeschaltet.");
});
$("#close-elevation-profile").addEventListener("click", () => {
  elements.elevationProfile.hidden = true;
});
$("#export-event").addEventListener("click", exportEvent);
$("#share-event").addEventListener("click", shareEvent);
$("#create-garmin-token").addEventListener("click", () => updateGarminToken("POST"));
$("#revoke-garmin-token").addEventListener("click", () => updateGarminToken("DELETE"));
$("#garmin-participant").addEventListener("change", () => {
  garminTokenRequestGeneration += 1;
  $("#garmin-token").value = "";
});
$("#revoke-share").addEventListener("click", async () => {
  const event = activeEvent();
  if (!event.sharing || event.sharing.role !== "owner" || !window.confirm("Alle bisherigen Freigabelinks für dieses Event deaktivieren?")) return;
  try {
    const response = await fetch(`/api/shared-events/${encodeURIComponent(event.sharing.id)}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer " + event.sharing.token },
    });
    if (!response.ok) throw new Error("Freigabe konnte nicht beendet werden.");
    delete event.sharing;
    saveLocalEvents();
    renderEvents();
    elements.shareDialog.close();
    notify("Alle Freigabelinks wurden deaktiviert.");
  } catch (error) {
    notify(error.message);
  }
});
document.querySelectorAll(".copy-link").forEach((button) => {
  button.addEventListener("click", async () => {
    const input = $(`#${button.dataset.copy}`);
    if (!input.value) {
      notify("Nichts zum Kopieren vorhanden.");
      return;
    }
    try {
      await navigator.clipboard.writeText(input.value);
    } catch {
      input.select();
      if (!document.execCommand("copy")) {
        notify("Kopieren nicht möglich. Bitte den Text manuell kopieren.");
        return;
      }
    }
    notify("In die Zwischenablage kopiert.");
  });
});
$("#toggle-event-status").addEventListener("click", () => {
  const event = activeEvent();
  if (!canEditEvent(event)) return;
  event.status = event.status === "live" ? "completed" : "live";
  if (event.status === "completed") event.completedAt = new Date().toISOString();
  persist();
  renderEvents();
  notify(event.status === "completed" ? "Event abgeschlossen und lokal archiviert." : "Event ist jetzt live.");
});
$("#import-track").addEventListener("click", () => $("#track-file").click());
$("#track-file").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  const targetEvent = activeEvent();
  event.target.value = "";
  if (!file) return;
  if (!canEditEvent(targetEvent)) {
    notify("Dieses Event ist nur lesbar.");
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    notify("Dateien dürfen höchstens 10 MB groß sein.");
    return;
  }
  try {
    const contents = await file.text();
    if (file.name.toLowerCase().endsWith(".grouptrack.json")) {
      if (!importEventData(JSON.parse(contents))) throw new Error("Die Datei ist kein GroupTrack-Eventexport.");
      return;
    }
    if (file.name.toLowerCase().endsWith(".json") || file.name.toLowerCase().endsWith(".geojson")) {
      const data = JSON.parse(contents);
      if (data?.format === "grouptrack-event-v1") {
        if (!importEventData(data)) throw new Error("Der Eventexport ist ungültig.");
        return;
      }
    }
    const adapterId = file.name.toLowerCase().endsWith(".gpx") ? "gpx" : "geojson";
    const imported = await importTrack(adapterId, contents, { fileName: file.name });
    const name = window.prompt("Name der Person für diesen Track:", file.name.replace(/\.[^.]+$/, ""))?.trim();
    if (!name) return;
    const colorIndex = targetEvent.participants.length;
    const colors = ["#e76f51", "#2a9d8f", "#6674ce", "#c18a32", "#b35b87"];
    const participant = {
      id: makeId("participant"),
      name: name.slice(0, 48),
      color: colors[colorIndex % colors.length],
      paceKmh: 5,
      position: imported.route.at(-1),
      track: imported.route,
      source: imported.source,
    };
    targetEvent.participants.push(participant);
    if (targetEvent.route.length < 2) targetEvent.route = imported.route;
    persist(targetEvent);
    renderEvents();
    notify(`${imported.route.length} Trackpunkte aus ${adapterId.toUpperCase()} importiert.`);
  } catch (error) {
    notify(error instanceof SyntaxError ? "Die Datei enthält kein gültiges JSON." : error.message);
  }
});
$("#open-sidebar").addEventListener("click", () => $(".sidebar").classList.add("open"));
$("#close-sidebar").addEventListener("click", () => $(".sidebar").classList.remove("open"));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && mapMode) setMapMode(null);
});
window.addEventListener("pagehide", stopLocationTracking);
document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.querySelectorAll('button[value="cancel"]').forEach((button) => {
    button.addEventListener("click", () => {
      if (dialog !== elements.participantDialog || !personDialogBusy) dialog.close();
    });
  });
  dialog.addEventListener("cancel", (event) => {
    if (dialog === elements.participantDialog && personDialogBusy) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    if (dialog === elements.poiDialog && mapMode === "poi") setMapMode(null);
    if (dialog === elements.poiDialog) {
      pendingPoiCoordinates = null;
      pendingPoiEventId = null;
    }
  });
});

const supportedFileTypes = listTrackAdapters().flatMap((adapter) => adapter.fileExtensions).join(", ");
$("#import-track").title = `Unterstützt: ${supportedFileTypes} und GroupTrack-Eventdateien.`;
renderEvents();
initializeMap();
loadSharedEventFromLink().finally(() => {
  for (const event of events) {
    if (event.sharing?.pending && canEditEvent(event)) scheduleSharedSync(event);
  }
});
setInterval(pollSharedEvent, 10_000);
