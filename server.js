import { createServer } from "node:http";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { distanceKm, isCoordinate, limitTrackPoints } from "./public/core.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicRoot = resolve(root, "public");
const mapLibreRoot = resolve(root, "node_modules/maplibre-gl/dist");
const dataRoot = resolve(process.env.GROUPTRACK_DATA_DIR ?? resolve(root, "data"));
const sharedEventsPath = resolve(dataRoot, "shared-events.json");
const peoplePath = resolve(dataRoot, "people.json");
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST ?? "127.0.0.1";
const MAX_BODY_BYTES = 1_000_000;
const MAX_SHARED_EVENTS = 1_000;
const CREATE_LIMIT = 10;
const PERSON_CREATE_LIMIT = 100;
const CREATE_WINDOW_MS = 60 * 60 * 1000;
const sharedEvents = new Map();
const people = new Map();
const createRequests = new Map();
const personCreateRequests = new Map();
const garminUpdateRequests = new Map();
const mutationQueues = new Map();
let persistence = Promise.resolve();
const contentSecurityPolicy = "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.openfreemap.org https://*.openstreetmap.org https://s3.amazonaws.com; font-src 'self' data:; connect-src 'self' https://*.openfreemap.org https://*.openstreetmap.org https://s3.amazonaws.com https://api.open-meteo.com; worker-src 'self' blob:";
const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function isValidHash(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function normalizeGarminTokenHashes(tokenHashes) {
  const normalized = Object.create(null);
  if (tokenHashes && typeof tokenHashes === "object") {
    for (const [participantId, tokenHash] of Object.entries(tokenHashes)) {
      if (typeof participantId === "string" && isValidHash(tokenHash)) {
        normalized[participantId] = tokenHash;
      }
    }
  }
  return normalized;
}

function validPersonId(id) {
  return typeof id === "string" && /^participant-[a-f0-9-]{36}$/i.test(id);
}

function authorizedPerson(id, token) {
  const person = people.get(id);
  return person && typeof token === "string" && /^[a-f0-9]{64}$/i.test(token)
    && timingSafeEqual(Buffer.from(hashToken(token), "hex"), Buffer.from(person.ownerHash, "hex"));
}

function eventPeople(event, previous = [], credentials = {}, consents) {
  if (!credentials || typeof credentials !== "object" || Array.isArray(credentials)) {
    throw Object.assign(new Error("Ungültige Personenzugänge."), { status: 400 });
  }
  if (consents !== undefined && (!Array.isArray(consents) || consents.some((id) => typeof id !== "string"))) {
    throw Object.assign(new Error("Ungültige Personenfreigaben."), { status: 400 });
  }
  const ids = new Set(event.participants.map((person) => person.id));
  const consented = consents === undefined ? null : new Set(consents);
  const linked = new Set(previous.filter((id) => ids.has(id) && people.has(id)
    && (!consented || consented.has(id))));
  for (const [id, token] of Object.entries(credentials)) {
    if (!ids.has(id) || typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token)
      || !consented?.has(id)
      || (people.has(id) && !authorizedPerson(id, token))) {
      throw Object.assign(new Error("Ungültiger Personenzugang."), { status: 403 });
    }
    if (people.has(id)) linked.add(id);
  }
  return [...linked];
}

function sanitizeEvent(event) {
  if (!event || typeof event.name !== "string"
    || !Array.isArray(event.route) || !Array.isArray(event.pois) || !Array.isArray(event.participants)) {
    throw new Error("Ungültiges Event.");
  }
  if (event.participants.length > 100) {
    throw new Error("Ein Event darf höchstens 100 Personen enthalten.");
  }
  return {
    name: event.name.trim().slice(0, 64) || "Neues Event",
    status: ["planned", "live", "completed"].includes(event.status) ? event.status : "planned",
    createdAt: typeof event.createdAt === "string" ? event.createdAt.slice(0, 40) : new Date().toISOString(),
    ...(typeof event.startsAt === "string" ? { startsAt: event.startsAt.slice(0, 40) } : {}),
    ...(typeof event.completedAt === "string" ? { completedAt: event.completedAt.slice(0, 40) } : {}),
    route: limitTrackPoints(event.route),
    pois: event.pois.filter((poi) => poi && typeof poi.name === "string" && isCoordinate(poi.coordinates))
      .slice(0, 500)
      .map((poi) => ({
        id: typeof poi.id === "string" ? poi.id.slice(0, 100) : randomUUID(),
        name: poi.name.trim().slice(0, 48) || "POI",
        type: ["water", "checkpoint", "finish"].includes(poi.type) ? poi.type : "water",
        coordinates: poi.coordinates.map(Number),
      })),
    participants: event.participants.filter((person) => person && typeof person.name === "string")
      .slice(0, 100)
      .map((person) => ({
        id: typeof person.id === "string" ? person.id.slice(0, 100) : randomUUID(),
        name: person.name.trim().slice(0, 48) || "Teilnehmende Person",
        color: /^#[0-9a-f]{6}$/i.test(person.color ?? "") ? person.color : "#6178e5",
        paceKmh: Number.isFinite(Number(person.paceKmh)) && Number(person.paceKmh) > 0 ? Math.min(Number(person.paceKmh), 40) : 5,
        position: isCoordinate(person.position) ? person.position.map(Number) : null,
        track: limitTrackPoints(person.track),
      })),
  };
}

async function loadSharedEvents() {
  try {
    const records = JSON.parse(await readFile(sharedEventsPath, "utf8"));
    for (const [id, record] of Object.entries(records)) {
      if (!/^[a-f0-9-]{36}$/i.test(id) || !isValidHash(record?.viewHash)
        || !isValidHash(record?.editHash) || (record.ownerHash !== undefined && !isValidHash(record.ownerHash))
        || !Number.isInteger(record?.revision)) continue;
      try {
        sharedEvents.set(id, {
          event: sanitizeEvent(record.event),
          viewHash: record.viewHash,
          editHash: record.editHash,
          ...(record.ownerHash ? { ownerHash: record.ownerHash } : {}),
          garminTokenHashes: normalizeGarminTokenHashes(record.garminTokenHashes),
          personIds: Array.isArray(record.personIds) ? record.personIds.filter(validPersonId) : [],
          revision: record.revision,
        });
      } catch {
        // Ignore an invalid stored event without exposing malformed data to viewers.
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Freigegebene Events konnten nicht geladen werden.");
  }
}

async function loadPeople() {
  try {
    const records = JSON.parse(await readFile(peoplePath, "utf8"));
    for (const [id, person] of Object.entries(records)) {
      if (validPersonId(id) && isValidHash(person?.ownerHash)
        && (person.tokenHash === null || isValidHash(person.tokenHash))) {
        people.set(id, person);
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function savePeople() {
  persistence = persistence.catch(() => {}).then(async () => {
    await mkdir(dataRoot, { recursive: true, mode: 0o700 });
    const temporaryPath = `${peoplePath}.${randomUUID()}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(Object.fromEntries(people)), { mode: 0o600 });
    await rename(temporaryPath, peoplePath);
  });
  return persistence;
}

function saveSharedEvents() {
  persistence = persistence.catch(() => {}).then(async () => {
    await mkdir(dataRoot, { recursive: true, mode: 0o700 });
    const temporaryPath = `${sharedEventsPath}.${randomUUID()}.tmp`;
    const records = Object.fromEntries([...sharedEvents].map(([id, record]) => [id, record]));
    await writeFile(temporaryPath, JSON.stringify(records), { mode: 0o600 });
    await rename(temporaryPath, sharedEventsPath);
  });
  return persistence;
}

function sendJson(response, status, body) {
  const content = JSON.stringify(body);
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(content),
    "Content-Security-Policy": contentSecurityPolicy,
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  response.end(content);
}

async function readJsonBody(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) throw Object.assign(new Error("Request too large"), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Invalid JSON"), { status: 400 });
  }
}

function getAccess(request, record) {
  const [scheme, token] = (request.headers.authorization ?? "").split(" ");
  if (scheme !== "Bearer" || !/^[a-f0-9]{64}$/i.test(token ?? "")) return null;
  const hash = Buffer.from(hashToken(token), "hex");
  if (record.ownerHash && timingSafeEqual(hash, Buffer.from(record.ownerHash, "hex"))) return "owner";
  if (timingSafeEqual(hash, Buffer.from(record.editHash, "hex"))) return "edit";
  if (timingSafeEqual(hash, Buffer.from(record.viewHash, "hex"))) return "view";
  return null;
}

function allowCreate(request, requests = createRequests, limit = CREATE_LIMIT) {
  const now = Date.now();
  const address = request.socket.remoteAddress ?? "unknown";
  const previous = requests.get(address) ?? { count: 0, resetAt: now + CREATE_WINDOW_MS };
  if (now >= previous.resetAt) {
    previous.count = 0;
    previous.resetAt = now + CREATE_WINDOW_MS;
  }
  if (previous.count >= limit) return false;
  previous.count += 1;
  requests.set(address, previous);
  return true;
}

function serializeMutation(key, operation) {
  if (key.startsWith("person:")) key = "people";
  const previous = mutationQueues.get(key) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(operation);
  mutationQueues.set(key, current);
  return current.finally(() => {
    if (mutationQueues.get(key) === current) mutationQueues.delete(key);
  });
}

async function handleApi(request, response, pathname) {
  if (pathname === "/api/people" && request.method === "POST") {
    if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
      sendJson(response, 415, { error: "Content-Type application/json erforderlich." });
      return;
    }
    const body = await readJsonBody(request);
    if (!validPersonId(body?.id)) {
      sendJson(response, 400, { error: "Ungültige Personen-ID." });
      return;
    }
    if (typeof body.ownerToken !== "string" || !/^[a-f0-9]{64}$/i.test(body.ownerToken)) {
      sendJson(response, 400, { error: "Ungültiger Personenzugang." });
      return;
    }
    await serializeMutation(`person:${body.id}`, async () => {
      const ownerHash = hashToken(body.ownerToken);
      const existing = people.get(body.id);
      if (existing) {
        if (timingSafeEqual(Buffer.from(ownerHash, "hex"), Buffer.from(existing.ownerHash, "hex"))) {
          sendJson(response, 200, { ownerToken: body.ownerToken });
        } else {
          sendJson(response, 409, { error: "Personenzugang existiert bereits." });
        }
        return;
      }
      if (!allowCreate(request, personCreateRequests, PERSON_CREATE_LIMIT)) {
        sendJson(response, 429, { error: "Zu viele Zugänge erstellt. Bitte später erneut versuchen." });
        return;
      }
      people.set(body.id, { ownerHash, tokenHash: null });
      try {
        await savePeople();
      } catch {
        people.delete(body.id);
        throw Object.assign(new Error("Personenzugang konnte nicht gespeichert werden."), { status: 500 });
      }
      sendJson(response, 201, { ownerToken: body.ownerToken });
    });
    return;
  }

  const personTokenMatch = pathname.match(/^\/api\/people\/(participant-[a-f0-9-]{36})\/token$/i);
  if (personTokenMatch) {
    if (request.method !== "POST" && request.method !== "DELETE") {
      response.writeHead(405, { Allow: "POST, DELETE" }).end();
      return;
    }
    const id = personTokenMatch[1];
    const [scheme, ownerToken] = (request.headers.authorization ?? "").split(" ");
    await serializeMutation(`person:${id}`, async () => {
      const person = people.get(id);
      if (!person || scheme !== "Bearer" || !authorizedPerson(id, ownerToken)) {
        sendJson(response, 403, { error: "Ungültiger Personenzugang." });
        return;
      }
      const previous = person.tokenHash;
      if (request.method === "DELETE" && !previous) {
        sendJson(response, 404, { error: "Für diese Person ist kein Token aktiv." });
        return;
      }
      const token = request.method === "POST" ? randomBytes(32).toString("hex") : null;
      person.tokenHash = token ? hashToken(token) : null;
      try {
        await savePeople();
      } catch {
        person.tokenHash = previous;
        throw Object.assign(new Error("Token konnte nicht gespeichert werden."), { status: 500 });
      }
      if (token) sendJson(response, 201, { token });
      else response.writeHead(204, { "Cache-Control": "no-store" }).end();
    });
    return;
  }

  if (pathname === "/api/garmin-position") {
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    const [scheme, token] = (request.headers.authorization ?? "").split(" ");
    const tokenHash = /^[a-f0-9]{64}$/i.test(token ?? "") ? hashToken(token) : null;
    const entry = tokenHash && [...people].find(([, person]) => person.tokenHash
      && timingSafeEqual(Buffer.from(tokenHash, "hex"), Buffer.from(person.tokenHash, "hex")));
    if (scheme !== "Bearer" || !entry) {
      sendJson(response, 401, { error: "Ungültiger oder widerrufener Garmin-Zugriffsschlüssel." });
      return;
    }
    if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
      sendJson(response, 415, { error: "Content-Type application/json erforderlich." });
      return;
    }
    const body = await readJsonBody(request);
    if (entry[1].tokenHash !== tokenHash) {
      sendJson(response, 401, { error: "Ungültiger oder widerrufener Garmin-Zugriffsschlüssel." });
      return;
    }
    const coordinate = [body?.longitude, body?.latitude];
    if (!coordinate.every((value) => typeof value === "number") || !isCoordinate(coordinate)) {
      sendJson(response, 400, { error: "Ungültige GPS-Koordinaten." });
      return;
    }
    await serializeMutation(`person:${entry[0]}`, () => serializeMutation("shared-events", async () => {
      const currentPerson = people.get(entry[0]);
      if (!currentPerson?.tokenHash
        || !timingSafeEqual(Buffer.from(tokenHash, "hex"), Buffer.from(currentPerson.tokenHash, "hex"))) {
        sendJson(response, 401, { error: "Ungültiger oder widerrufener Garmin-Zugriffsschlüssel." });
        return;
      }
      const targets = [...sharedEvents.values()].filter((record) => record.event.status === "live"
        && record.personIds?.includes(entry[0])
        && record.event.participants.some((person) => person.id === entry[0]));
      if (!targets.length) {
        sendJson(response, 409, { error: "Für diese Person ist kein zugeordnetes Event live." });
        return;
      }
      const updateKey = `person:${entry[0]}`;
      const now = Date.now();
      if (now - (garminUpdateRequests.get(updateKey) ?? 0) < 5_000) {
        sendJson(response, 429, { error: "Bitte GPS-Positionen frühestens alle fünf Sekunden senden." });
        return;
      }
      garminUpdateRequests.set(updateKey, now);
      const previous = targets.map((record) => {
        const participant = record.event.participants.find((person) => person.id === entry[0]);
        const state = { record, participant, position: participant.position, track: participant.track, revision: record.revision };
        participant.position = coordinate;
        participant.track = [...(participant.track ?? [])];
        if (!participant.track.length || distanceKm(participant.track.at(-1), coordinate) > 0.005) {
          participant.track.push(coordinate);
          if (participant.track.length > 10_000) participant.track = participant.track.slice(-10_000);
        }
        record.revision += 1;
        return state;
      });
      try {
        await saveSharedEvents();
      } catch {
        for (const state of previous) {
          state.participant.position = state.position;
          state.participant.track = state.track;
          state.record.revision = state.revision;
        }
        garminUpdateRequests.delete(updateKey);
        throw Object.assign(new Error("Garmin-Position konnte nicht gespeichert werden."), { status: 500 });
      }
      sendJson(response, 200, { updatedEvents: targets.length });
    }));
    return;
  }

  if (pathname === "/api/shared-events" && request.method === "POST") {
    if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
      sendJson(response, 415, { error: "Content-Type application/json erforderlich." });
      return;
    }
    if (!allowCreate(request)) {
      sendJson(response, 429, { error: "Zu viele Events erstellt. Bitte später erneut versuchen." });
      return;
    }
    if (sharedEvents.size >= MAX_SHARED_EVENTS) {
      sendJson(response, 507, { error: "Der Event-Speicher ist voll." });
      return;
    }
    const body = await readJsonBody(request);
    let event;
    try {
      event = sanitizeEvent(body?.event);
    } catch (error) {
      throw Object.assign(new Error(error.message), { status: 400 });
    }
    await serializeMutation("shared-events", async () => {
      if (sharedEvents.size >= MAX_SHARED_EVENTS) {
        sendJson(response, 507, { error: "Der Event-Speicher ist voll." });
        return;
      }
      const viewerToken = randomBytes(32).toString("hex");
      const editorToken = randomBytes(32).toString("hex");
      const ownerToken = randomBytes(32).toString("hex");
      const id = randomUUID();
      const record = {
        event,
        viewHash: hashToken(viewerToken),
        editHash: hashToken(editorToken),
        ownerHash: hashToken(ownerToken),
        garminTokenHashes: Object.create(null),
        personIds: eventPeople(event, [], body.personTokens, body.personConsents),
        revision: 1,
      };
      sharedEvents.set(id, record);
      try {
        await saveSharedEvents();
      } catch {
        sharedEvents.delete(id);
        throw Object.assign(new Error("Event konnte nicht gespeichert werden."), { status: 500 });
      }
      sendJson(response, 201, { id, viewerToken, editorToken, ownerToken, event, revision: record.revision });
    });
    return;
  }

  const garminMatch = pathname.match(/^\/api\/shared-events\/([a-f0-9-]{36})\/garmin-(token|position)$/i);
  const personConsentMatch = pathname.match(/^\/api\/shared-events\/([a-f0-9-]{36})\/person-consents\/(participant-[a-f0-9-]{36})$/i);
  if (personConsentMatch) {
    if (request.method !== "DELETE") {
      response.writeHead(405, { Allow: "DELETE" }).end();
      return;
    }
    if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
      sendJson(response, 415, { error: "Content-Type application/json erforderlich." });
      return;
    }
    const body = await readJsonBody(request);
    const [, eventId, participantId] = personConsentMatch;
    await serializeMutation("shared-events", async () => {
      const record = sharedEvents.get(eventId);
      if (!record) {
        sendJson(response, 404, { error: "Event nicht gefunden." });
        return;
      }
      const access = getAccess(request, record);
      if ((access !== "owner" && access !== "edit") || !authorizedPerson(participantId, body?.ownerToken)) {
        sendJson(response, 403, { error: "Ungültige Personenfreigabe." });
        return;
      }
      if (!(record.personIds ?? []).includes(participantId)) {
        sendJson(response, 200, { revision: record.revision, changed: false });
        return;
      }
      const previousPersonIds = record.personIds;
      const previousGarminTokenHashes = record.garminTokenHashes;
      const previousRevision = record.revision;
      record.personIds = previousPersonIds.filter((id) => id !== participantId);
      record.garminTokenHashes = normalizeGarminTokenHashes(previousGarminTokenHashes);
      delete record.garminTokenHashes[participantId];
      record.revision += 1;
      try {
        await saveSharedEvents();
      } catch {
        record.personIds = previousPersonIds;
        record.garminTokenHashes = previousGarminTokenHashes;
        record.revision = previousRevision;
        throw Object.assign(new Error("Personenfreigabe konnte nicht widerrufen werden."), { status: 500 });
      }
      sendJson(response, 200, { revision: record.revision, changed: true });
    });
    return;
  }

  if (garminMatch) {
    const record = sharedEvents.get(garminMatch[1]);
    if (!record) {
      sendJson(response, 404, { error: "Event nicht gefunden." });
      return;
    }
    if (garminMatch[2] === "token") {
      if (request.method !== "POST" && request.method !== "DELETE") {
        response.writeHead(405, { Allow: "POST, DELETE" }).end();
        return;
      }
      if (getAccess(request, record) !== "owner") {
        sendJson(response, 403, { error: "Nur der Besitzer kann Garmin-Zugriffsschlüssel verwalten." });
        return;
      }
      if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
        sendJson(response, 415, { error: "Content-Type application/json erforderlich." });
        return;
      }
      const body = await readJsonBody(request);
      const participantId = body?.participantId;
      if (typeof participantId !== "string"
        || !record.event.participants.some((participant) => participant.id === participantId)) {
        sendJson(response, 400, { error: "Ungültige teilnehmende Person." });
        return;
      }
      await serializeMutation("shared-events", async () => {
        const currentRecord = sharedEvents.get(garminMatch[1]);
        if (!currentRecord) {
          sendJson(response, 404, { error: "Event nicht gefunden." });
          return;
        }
        if (getAccess(request, currentRecord) !== "owner") {
          sendJson(response, 403, { error: "Nur der Besitzer kann Garmin-Zugriffsschlüssel verwalten." });
          return;
        }
        if (!currentRecord.event.participants.some((participant) => participant.id === participantId)) {
          sendJson(response, 400, { error: "Ungültige teilnehmende Person." });
          return;
        }
        if (people.has(participantId) && !currentRecord.personIds?.includes(participantId)) {
          sendJson(response, 403, { error: "Für diese Person ist keine Garmin-Freigabe für das Event erteilt." });
          return;
        }
        currentRecord.garminTokenHashes = normalizeGarminTokenHashes(currentRecord.garminTokenHashes);
        const previousTokenHash = currentRecord.garminTokenHashes[participantId];
        if (request.method === "DELETE") {
          if (!previousTokenHash) {
            sendJson(response, 404, { error: "Für diese Person ist kein Garmin-Zugriffsschlüssel aktiv." });
            return;
          }
          delete currentRecord.garminTokenHashes[participantId];
          try {
            await saveSharedEvents();
          } catch {
            currentRecord.garminTokenHashes[participantId] = previousTokenHash;
            throw Object.assign(new Error("Garmin-Zugriffsschlüssel konnte nicht widerrufen werden."), { status: 500 });
          }
          response.writeHead(204, { "Cache-Control": "no-store" }).end();
          return;
        }
        const token = randomBytes(32).toString("hex");
        currentRecord.garminTokenHashes[participantId] = hashToken(token);
        try {
          await saveSharedEvents();
        } catch {
          if (previousTokenHash) currentRecord.garminTokenHashes[participantId] = previousTokenHash;
          else delete currentRecord.garminTokenHashes[participantId];
          throw Object.assign(new Error("Garmin-Zugriffsschlüssel konnte nicht gespeichert werden."), { status: 500 });
        }
        sendJson(response, 201, { token });
      });
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    const [scheme, token] = (request.headers.authorization ?? "").split(" ");
    const tokenHash = /^[a-f0-9]{64}$/i.test(token ?? "") ? hashToken(token) : null;
    const device = tokenHash && Object.entries(record.garminTokenHashes ?? {})
      .find(([, hash]) => timingSafeEqual(Buffer.from(tokenHash, "hex"), Buffer.from(hash, "hex")));
    if (scheme !== "Bearer" || !device) {
      sendJson(response, 401, { error: "Ungültiger oder widerrufener Garmin-Zugriffsschlüssel." });
      return;
    }
    if (!request.headers["content-type"]?.toLowerCase().startsWith("application/json")) {
      sendJson(response, 415, { error: "Content-Type application/json erforderlich." });
      return;
    }
    if (record.event.status !== "live") {
      sendJson(response, 409, { error: "Das Event ist nicht live." });
      return;
    }
    const body = await readJsonBody(request);
    const coordinate = [body?.longitude, body?.latitude];
    if (!coordinate.every((value) => typeof value === "number") || !isCoordinate(coordinate)) {
      sendJson(response, 400, { error: "Ungültige GPS-Koordinaten." });
      return;
    }
    await serializeMutation("shared-events", async () => {
      const currentRecord = sharedEvents.get(garminMatch[1]);
      if (!currentRecord) {
        sendJson(response, 404, { error: "Event nicht gefunden." });
        return;
      }
      currentRecord.garminTokenHashes = normalizeGarminTokenHashes(currentRecord.garminTokenHashes);
      const currentTokenHash = currentRecord.garminTokenHashes[device[0]];
      if (currentRecord !== record || !currentTokenHash
        || !timingSafeEqual(Buffer.from(tokenHash, "hex"), Buffer.from(currentTokenHash, "hex"))) {
        sendJson(response, 401, { error: "Ungültiger oder widerrufener Garmin-Zugriffsschlüssel." });
        return;
      }
      if (people.has(device[0]) && !currentRecord.personIds?.includes(device[0])) {
        sendJson(response, 401, { error: "Für diese Person ist keine Garmin-Freigabe für das Event erteilt." });
        return;
      }
      if (currentRecord.event.status !== "live") {
        sendJson(response, 409, { error: "Das Event ist nicht live." });
        return;
      }
      const participant = currentRecord.event.participants.find((person) => person.id === device[0]);
      if (!participant) {
        delete currentRecord.garminTokenHashes[device[0]];
        await saveSharedEvents();
        sendJson(response, 404, { error: "Teilnehmende Person nicht gefunden." });
        return;
      }
      const updateKey = `${garminMatch[1]}:${device[0]}`;
      const now = Date.now();
      if (now - (garminUpdateRequests.get(updateKey) ?? 0) < 5_000) {
        sendJson(response, 429, { error: "Bitte GPS-Positionen frühestens alle fünf Sekunden senden." });
        return;
      }
      garminUpdateRequests.set(updateKey, now);
      const previousPosition = participant.position;
      const previousTrack = participant.track ? [...participant.track] : null;
      const previousRevision = currentRecord.revision;
      participant.position = coordinate;
      participant.track ??= [];
      const lastPosition = participant.track.at(-1);
      if (!lastPosition || distanceKm(lastPosition, coordinate) > 0.005) {
        participant.track.push(coordinate);
        if (participant.track.length > 10_000) participant.track = participant.track.slice(-10_000);
      }
      currentRecord.revision += 1;
      const revision = currentRecord.revision;
      try {
        await saveSharedEvents();
      } catch {
        participant.position = previousPosition;
        if (previousTrack) participant.track = previousTrack;
        else delete participant.track;
        currentRecord.revision = previousRevision;
        throw Object.assign(new Error("Garmin-Position konnte nicht gespeichert werden."), { status: 500 });
      }
      sendJson(response, 200, { revision });
    });
    return;
  }

  const match = pathname.match(/^\/api\/shared-events\/([a-f0-9-]{36})$/i);
  if (!match) {
    sendJson(response, 404, { error: "Nicht gefunden." });
    return;
  }
  if (request.method !== "GET" && request.method !== "PUT" && request.method !== "DELETE") {
    response.writeHead(405, { Allow: "GET, PUT, DELETE" }).end();
    return;
  }
  const record = sharedEvents.get(match[1]);
  if (!record) {
    sendJson(response, 404, { error: "Event nicht gefunden." });
    return;
  }
  const access = getAccess(request, record);
  if (!access) {
    sendJson(response, 401, { error: "Ungültiger oder fehlender Zugriffsschlüssel." });
    return;
  }
  if (request.method === "GET") {
    sendJson(response, 200, {
      event: record.event,
      revision: record.revision,
      ...(access === "view" ? {} : { personConsents: record.personIds ?? [] }),
    });
    return;
  }
  if (request.method === "DELETE") {
    if (access !== "owner" && !(access === "edit" && !record.ownerHash)) {
      sendJson(response, 403, { error: "Nur der Besitzer kann die Freigabe beenden." });
      return;
    }
    await serializeMutation("shared-events", async () => {
      const currentRecord = sharedEvents.get(match[1]);
      if (!currentRecord) {
        sendJson(response, 404, { error: "Event nicht gefunden." });
        return;
      }
      const currentAccess = getAccess(request, currentRecord);
      if (currentAccess !== "owner" && !(currentAccess === "edit" && !currentRecord.ownerHash)) {
        sendJson(response, 403, { error: "Nur der Besitzer kann die Freigabe beenden." });
        return;
      }
      sharedEvents.delete(match[1]);
      try {
        await saveSharedEvents();
      } catch {
        sharedEvents.set(match[1], currentRecord);
        throw Object.assign(new Error("Freigabe konnte nicht beendet werden."), { status: 500 });
      }
      response.writeHead(204, { "Cache-Control": "no-store" }).end();
    });
    return;
  }
  if (request.method === "PUT") {
    if (access !== "edit" && access !== "owner") {
      sendJson(response, 403, { error: "Dieser Link erlaubt nur das Ansehen." });
      return;
    }
    const body = await readJsonBody(request);
    let event;
    try {
      event = sanitizeEvent(body?.event);
    } catch (error) {
      throw Object.assign(new Error(error.message), { status: 400 });
    }
    await serializeMutation("shared-events", async () => {
      const currentRecord = sharedEvents.get(match[1]);
      if (!currentRecord) {
        sendJson(response, 404, { error: "Event nicht gefunden." });
        return;
      }
      const currentAccess = getAccess(request, currentRecord);
      if (currentAccess !== "edit" && currentAccess !== "owner") {
        sendJson(response, 403, { error: "Dieser Link erlaubt nur das Ansehen." });
        return;
      }
      if (!Number.isInteger(body.revision) || body.revision !== currentRecord.revision) {
        sendJson(response, 409, { error: "Das Event wurde zwischenzeitlich geändert.", revision: currentRecord.revision });
        return;
      }
      const previousEvent = currentRecord.event;
      const previousPersonIds = currentRecord.personIds;
      const previousGarminTokenHashes = currentRecord.garminTokenHashes;
      const personIds = eventPeople(event, currentRecord.personIds ?? [], body.personTokens, body.personConsents);
      currentRecord.garminTokenHashes = normalizeGarminTokenHashes(currentRecord.garminTokenHashes);
      for (const id of previousPersonIds ?? []) {
        if (!personIds.includes(id)) delete currentRecord.garminTokenHashes[id];
      }
      currentRecord.event = event;
      currentRecord.personIds = personIds;
      currentRecord.revision += 1;
      const revision = currentRecord.revision;
      try {
        await saveSharedEvents();
      } catch {
        currentRecord.event = previousEvent;
        currentRecord.personIds = previousPersonIds;
        currentRecord.garminTokenHashes = previousGarminTokenHashes;
        currentRecord.revision -= 1;
        throw Object.assign(new Error("Event konnte nicht gespeichert werden."), { status: 500 });
      }
      sendJson(response, 200, { revision });
    });
    return;
  }
  response.writeHead(405, { Allow: "GET, PUT, DELETE" }).end();
}

function resolveStaticPath(pathname) {
  if (pathname.startsWith("/vendor/")) {
    return resolve(mapLibreRoot, pathname.slice("/vendor/".length));
  }
  return resolve(publicRoot, `.${pathname === "/" ? "/index.html" : pathname}`);
}

const server = createServer(async (request, response) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }

  if (pathname.startsWith("/api/")) {
    try {
      await handleApi(request, response, pathname);
    } catch (error) {
      sendJson(response, error.status ?? 500, { error: error.status ? error.message : "Serverfehler." });
    }
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" }).end();
    return;
  }

  const filePath = resolveStaticPath(pathname);
  const allowedRoot = pathname.startsWith("/vendor/") ? mapLibreRoot : publicRoot;
  if (filePath !== allowedRoot && !filePath.startsWith(`${allowedRoot}${sep}`)) {
    response.writeHead(404).end();
    return;
  }

  try {
    const body = await readFile(filePath);
    response.writeHead(200, {
      "Cache-Control": "no-cache",
      "Content-Length": body.length,
      "Content-Security-Policy": contentSecurityPolicy,
      "Content-Type": mimeTypes[extname(filePath)] ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "geolocation=(self)",
    });
    response.end(request.method === "HEAD" ? undefined : body);
  } catch {
    response.writeHead(404).end("Not found");
  }
});

await loadPeople();
await loadSharedEvents();
server.listen(port, host, () => {
  console.log(`GroupTrack läuft unter http://${host}:${port}`);
});
