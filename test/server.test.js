import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID } from "node:crypto";

const root = fileURLToPath(new URL("../", import.meta.url));

async function findFreePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function startServer(port, dataDirectory) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: root,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), GROUPTRACK_DATA_DIR: dataDirectory },
    stdio: "ignore",
  });
  const url = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error("GroupTrack server exited during startup.");
    try {
      if ((await fetch(url)).ok) return { child, url };
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  child.kill();
  throw new Error("GroupTrack server did not start.");
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await exited;
}

function startPartialJsonPost(url, headers) {
  let request;
  const response = new Promise((resolve, reject) => {
    request = httpRequest(url, { method: "POST", headers }, (result) => {
      result.resume();
      result.on("end", () => resolve(result.statusCode));
    });
    request.on("error", reject);
    request.write('{"longitude":8.6,');
  });
  return {
    complete: () => request.end('"latitude":47.4}'),
    response,
  };
}

test("shared events enforce viewer/editor access, revisions, and disk persistence", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "grouptrack-"));
  const port = await findFreePort();
  let running = await startServer(port, dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    await rm(dataDirectory, { recursive: true, force: true });
  });

  const event = {
    name: "Testlauf",
    status: "live",
    route: [[8.5, 47.3], [8.6, 47.4]],
    pois: [{ id: "water", name: "Wasser", type: "water", coordinates: [8.55, 47.35] }],
    participants: [{ id: "runner", name: "Alex", color: "#6178e5", paceKmh: 8, position: [8.5, 47.3], track: [] }],
  };
  const createdResponse = await fetch(`${running.url}/api/shared-events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event }),
  });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  assert.match(created.id, /^[a-f0-9-]{36}$/i);
  assert.match(created.viewerToken, /^[a-f0-9]{64}$/i);
  assert.match(created.editorToken, /^[a-f0-9]{64}$/i);
  assert.match(created.ownerToken, /^[a-f0-9]{64}$/i);
  assert.doesNotMatch(JSON.stringify(created), /viewHash|editHash|ownerHash/);
  const savedRecords = await readFile(join(dataDirectory, "shared-events.json"), "utf8");
  assert.equal(savedRecords.includes(created.viewerToken), false);
  assert.equal(savedRecords.includes(created.editorToken), false);
  assert.equal(savedRecords.includes(created.ownerToken), false);
  assert.equal((await fetch(`${running.url}/api/shared-events`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ event }),
  })).status, 415);

  const resource = `${running.url}/api/shared-events/${created.id}`;
  assert.equal((await fetch(resource)).status, 401);
  const viewHeaders = { Authorization: "Bearer " + created.viewerToken };
  const editHeaders = { Authorization: "Bearer " + created.editorToken };
  const ownerHeaders = { Authorization: "Bearer " + created.ownerToken };
  assert.equal((await fetch(resource, { headers: viewHeaders })).status, 200);
  assert.equal((await fetch(resource, {
    method: "PUT",
    headers: { ...viewHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ event, revision: 1 }),
  })).status, 403);

  const update = { ...event, name: "Aktualisierter Lauf" };
  const updatedResponse = await fetch(resource, {
    method: "PUT",
    headers: { ...editHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ event: update, revision: 1 }),
  });
  assert.equal(updatedResponse.status, 200);
  assert.deepEqual(await updatedResponse.json(), { revision: 2 });
  assert.equal((await (await fetch(resource, { headers: viewHeaders })).json()).event.name, update.name);
  assert.equal((await fetch(resource, {
    method: "PUT",
    headers: { ...editHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({ event, revision: 1 }),
  })).status, 409);
  assert.equal((await fetch(resource, { method: "DELETE", headers: viewHeaders })).status, 403);
  assert.equal((await fetch(resource, { method: "DELETE", headers: editHeaders })).status, 403);

  assert.equal((await fetch(`${running.url}/api/shared-events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event: { name: "Ungültig" } }),
  })).status, 400);

  await stopServer(running.child);
  running = await startServer(port, dataDirectory);
  const afterRestart = await fetch(resource, { headers: viewHeaders });
  assert.equal(afterRestart.status, 200);
  const persisted = await afterRestart.json();
  assert.equal(persisted.event.name, update.name);
  assert.equal(persisted.revision, 2);
  assert.equal((await fetch(resource, { method: "DELETE", headers: ownerHeaders })).status, 204);
  assert.equal((await fetch(resource, { headers: viewHeaders })).status, 404);
});

test("Garmin tokens are owner-managed and can only append live positions for one participant", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "grouptrack-"));
  const running = await startServer(await findFreePort(), dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    await rm(dataDirectory, { recursive: true, force: true });
  });
  const event = {
    name: "Trailrun",
    status: "live",
    route: [],
    pois: [],
    participants: [
      { id: "runner", name: "Alex", color: "#6178e5", paceKmh: 8, position: null, track: [] },
      { id: "other", name: "Sam", color: "#6178e5", paceKmh: 8, position: null, track: [] },
      { id: "__proto__", name: "Pat", color: "#6178e5", paceKmh: 8, position: null, track: [] },
    ],
  };
  const created = await (await fetch(`${running.url}/api/shared-events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event }),
  })).json();
  const resource = `${running.url}/api/shared-events/${created.id}`;
  const tokenUrl = `${resource}/garmin-token`;
  const positionUrl = `${resource}/garmin-position`;
  const ownerHeaders = { Authorization: "Bearer " + created.ownerToken, "Content-Type": "application/json" };
  const editorHeaders = { Authorization: "Bearer " + created.editorToken, "Content-Type": "application/json" };
  assert.equal((await fetch(tokenUrl, {
    method: "POST",
    headers: editorHeaders,
    body: JSON.stringify({ participantId: "runner" }),
  })).status, 403);
  assert.equal((await fetch(tokenUrl, {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({ participantId: "missing" }),
  })).status, 400);

  const issued = await fetch(tokenUrl, {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({ participantId: "runner" }),
  });
  assert.equal(issued.status, 201);
  const { token } = await issued.json();
  assert.match(token, /^[a-f0-9]{64}$/);
  const savedRecords = await readFile(join(dataDirectory, "shared-events.json"), "utf8");
  assert.equal(savedRecords.includes(token), false);

  const deviceHeaders = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  assert.equal((await fetch(resource, { headers: { Authorization: "Bearer " + token } })).status, 401);
  const prototypeParticipantTokenResponse = await fetch(tokenUrl, {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({ participantId: "__proto__" }),
  });
  assert.equal(prototypeParticipantTokenResponse.status, 201);
  const { token: prototypeParticipantToken } = await prototypeParticipantTokenResponse.json();
  assert.equal((await fetch(positionUrl, {
    method: "POST",
    headers: { Authorization: "Bearer " + prototypeParticipantToken, "Content-Type": "application/json" },
    body: JSON.stringify({ longitude: 8.7, latitude: 47.5 }),
  })).status, 200);
  assert.equal((await fetch(positionUrl, {
    method: "POST",
    headers: deviceHeaders,
    body: JSON.stringify({ longitude: 8.5, latitude: 47.3 }),
  })).status, 200);
  assert.equal((await fetch(positionUrl, {
    method: "POST",
    headers: deviceHeaders,
    body: JSON.stringify({ longitude: 8.5, latitude: 47.3 }),
  })).status, 429);
  assert.equal((await fetch(positionUrl, {
    method: "POST",
    headers: deviceHeaders,
    body: JSON.stringify({ longitude: 181, latitude: 47.3 }),
  })).status, 400);

  const otherIssued = await fetch(tokenUrl, {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({ participantId: "other" }),
  });
  const { token: otherToken } = await otherIssued.json();
  const pendingRevokedUpload = startPartialJsonPost(positionUrl, {
    Authorization: "Bearer " + otherToken,
    "Content-Type": "application/json",
  });
  assert.equal((await fetch(tokenUrl, {
    method: "DELETE",
    headers: ownerHeaders,
    body: JSON.stringify({ participantId: "other" }),
  })).status, 204);
  pendingRevokedUpload.complete();
  assert.equal(await pendingRevokedUpload.response, 401);

  const beforeComplete = await (await fetch(resource, {
    headers: { Authorization: "Bearer " + created.ownerToken },
  })).json();
  const pendingCompletedUpload = startPartialJsonPost(positionUrl, deviceHeaders);
  assert.equal((await fetch(resource, {
    method: "PUT",
    headers: editorHeaders,
    body: JSON.stringify({ event: { ...beforeComplete.event, status: "completed" }, revision: beforeComplete.revision }),
  })).status, 200);
  pendingCompletedUpload.complete();
  assert.equal(await pendingCompletedUpload.response, 409);
  assert.equal((await fetch(positionUrl, {
    method: "POST",
    headers: deviceHeaders,
    body: JSON.stringify({ longitude: 8.6, latitude: 47.4 }),
  })).status, 409);
  const updated = await (await fetch(resource, {
    headers: { Authorization: "Bearer " + created.viewerToken },
  })).json();
  assert.deepEqual(updated.event.participants[0].position, [8.5, 47.3]);
  assert.deepEqual(updated.event.participants[0].track, [[8.5, 47.3]]);
  assert.equal(updated.event.participants[1].position, null);
  assert.deepEqual(updated.event.participants[2].position, [8.7, 47.5]);

  assert.equal((await fetch(tokenUrl, {
    method: "DELETE",
    headers: ownerHeaders,
    body: JSON.stringify({ participantId: "runner" }),
  })).status, 204);
  assert.equal((await fetch(positionUrl, {
    method: "POST",
    headers: deviceHeaders,
    body: JSON.stringify({ longitude: 8.6, latitude: 47.4 }),
  })).status, 401);
});

test("persistent person tokens update only authorized live events across server restarts", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "grouptrack-"));
  const port = await findFreePort();
  let running = await startServer(port, dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    await rm(dataDirectory, { recursive: true, force: true });
  });
  const id = `participant-${randomUUID()}`;
  const ownerToken = randomBytes(32).toString("hex");
  const jsonHeaders = { "Content-Type": "application/json" };
  const createPerson = await fetch(`${running.url}/api/people`, {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ id, ownerToken }),
  });
  assert.equal(createPerson.status, 201);
  assert.deepEqual(await createPerson.json(), { ownerToken });
  const tokenUrl = `${running.url}/api/people/${id}/token`;
  assert.equal((await fetch(tokenUrl, { method: "POST" })).status, 403);
  const issued = await fetch(tokenUrl, { method: "POST", headers: { Authorization: `Bearer ${ownerToken}` } });
  const { token } = await issued.json();
  assert.equal(issued.status, 201);
  const personData = await readFile(join(dataDirectory, "people.json"), "utf8");
  assert.equal(personData.includes(ownerToken), false);
  assert.equal(personData.includes(token), false);

  const event = {
    name: "Lauf", status: "live", route: [], pois: [],
    participants: [{ id, name: "Alex", color: "#6178e5", paceKmh: 8, position: null, track: [] }],
  };
  const createEvent = async (data, personTokens, personConsents) => fetch(`${running.url}/api/shared-events`, {
    method: "POST", headers: jsonHeaders, body: JSON.stringify({ event: data, personTokens, personConsents }),
  });
  assert.equal((await createEvent(event, { [id]: ownerToken })).status, 403);
  assert.equal((await createEvent(event, { [id]: "a".repeat(64) }, [id])).status, 403);
  const first = await (await createEvent(event, { [id]: ownerToken }, [id])).json();
  const second = await (await createEvent(event, { [id]: ownerToken }, [id])).json();
  const unlinked = await (await createEvent(event)).json();
  const planned = await (await createEvent({ ...event, status: "planned" }, { [id]: ownerToken }, [id])).json();
  const eventFile = await readFile(join(dataDirectory, "shared-events.json"), "utf8");
  assert.equal(eventFile.includes(ownerToken), false);
  await stopServer(running.child);
  running = await startServer(port, dataDirectory);
  const positionUrl = `${running.url}/api/garmin-position`;
  const deviceHeaders = { ...jsonHeaders, Authorization: `Bearer ${token}` };
  const update = await fetch(positionUrl, {
    method: "POST", headers: deviceHeaders, body: JSON.stringify({ longitude: 8.5, latitude: 47.3 }),
  });
  assert.equal(update.status, 200);
  assert.deepEqual(await update.json(), { updatedEvents: 2 });
  const readEvent = async (created) => (await (await fetch(`${running.url}/api/shared-events/${created.id}`, {
    headers: { Authorization: `Bearer ${created.viewerToken}` },
  })).json());
  assert.deepEqual((await readEvent(first)).event.participants[0].position, [8.5, 47.3]);
  assert.deepEqual((await readEvent(second)).event.participants[0].track, [[8.5, 47.3]]);
  assert.equal((await readEvent(unlinked)).event.participants[0].position, null);
  assert.equal((await readEvent(planned)).event.participants[0].position, null);

  const pending = startPartialJsonPost(positionUrl, deviceHeaders);
  const rotated = await (await fetch(tokenUrl, {
    method: "POST", headers: { Authorization: `Bearer ${ownerToken}` },
  })).json();
  pending.complete();
  assert.equal(await pending.response, 401);
  assert.equal((await fetch(positionUrl, {
    method: "POST", headers: deviceHeaders, body: JSON.stringify({ longitude: 8.5, latitude: 47.3 }),
  })).status, 401);
  assert.equal((await fetch(tokenUrl, {
    method: "DELETE", headers: { Authorization: `Bearer ${ownerToken}` },
  })).status, 204);
  assert.equal((await fetch(positionUrl, {
    method: "POST", headers: { ...jsonHeaders, Authorization: `Bearer ${rotated.token}` },
    body: JSON.stringify({ longitude: 8.5, latitude: 47.3 }),
  })).status, 401);
});

test("person bindings survive edits but not removal and cannot be forged on event updates", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "grouptrack-"));
  const running = await startServer(await findFreePort(), dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    await rm(dataDirectory, { recursive: true, force: true });
  });
  const id = `participant-${randomUUID()}`;
  const ownerToken = randomBytes(32).toString("hex");
  const headers = { "Content-Type": "application/json" };
  const registration = await fetch(`${running.url}/api/people`, {
    method: "POST", headers, body: JSON.stringify({ id, ownerToken }),
  });
  assert.equal(registration.status, 201);
  assert.deepEqual(await registration.json(), { ownerToken });
  const event = {
    name: "Lauf", status: "live", route: [], pois: [],
    participants: [{ id, name: "Alex", position: null, track: [] }],
  };
  const created = await (await fetch(`${running.url}/api/shared-events`, {
    method: "POST", headers, body: JSON.stringify({ event }),
  })).json();
  const resource = `${running.url}/api/shared-events/${created.id}`;
  const put = (data, revision, personTokens, personConsents) => fetch(resource, {
    method: "PUT", headers: { ...headers, Authorization: `Bearer ${created.editorToken}` },
    body: JSON.stringify({ event: data, revision, personTokens, personConsents }),
  });
  assert.equal((await put(event, 1, { [id]: "b".repeat(64) }, [id])).status, 403);
  assert.equal((await put(event, 1, { [id]: ownerToken }, [id])).status, 200);
  assert.equal((await put(event, 2)).status, 200);
  assert.equal((await put(event, 3, {}, [])).status, 200);
  const { token } = await (await fetch(`${running.url}/api/people/${id}/token`, {
    method: "POST", headers: { Authorization: `Bearer ${ownerToken}` },
  })).json();
  assert.equal((await put({ ...event, participants: [] }, 4)).status, 200);
  assert.equal((await put(event, 5)).status, 200);
  const update = await fetch(`${running.url}/api/garmin-position`, {
    method: "POST", headers: { ...headers, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ longitude: 8.5, latitude: 47.3 }),
  });
  assert.equal(update.status, 409);
});

test("saved-person Garmin tokens require consent and are disabled by revocation", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "grouptrack-"));
  const running = await startServer(await findFreePort(), dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    await rm(dataDirectory, { recursive: true, force: true });
  });
  const id = `participant-${randomUUID()}`;
  const ownerToken = randomBytes(32).toString("hex");
  const headers = { "Content-Type": "application/json" };
  assert.equal((await fetch(`${running.url}/api/people`, {
    method: "POST", headers, body: JSON.stringify({ id, ownerToken }),
  })).status, 201);
  const event = {
    name: "Test", status: "live", route: [], pois: [],
    participants: [{ id, name: "Alex", position: null, track: [] }],
  };
  const created = await (await fetch(`${running.url}/api/shared-events`, {
    method: "POST", headers, body: JSON.stringify({ event }),
  })).json();
  const resource = `${running.url}/api/shared-events/${created.id}`;
  const eventOwner = { Authorization: "Bearer " + created.ownerToken };
  const tokenUrl = `${resource}/garmin-token`;
  const createGarminToken = () => fetch(tokenUrl, {
    method: "POST",
    headers: { ...headers, ...eventOwner },
    body: JSON.stringify({ participantId: id }),
  });
  assert.equal((await createGarminToken()).status, 403);
  assert.equal((await fetch(resource, {
    method: "PUT",
    headers: { ...headers, Authorization: "Bearer " + created.editorToken },
    body: JSON.stringify({ event, revision: 1, personTokens: { [id]: ownerToken }, personConsents: [id] }),
  })).status, 200);
  const issued = await createGarminToken();
  assert.equal(issued.status, 201);
  const { token } = await issued.json();
  assert.equal((await fetch(resource, {
    method: "PUT",
    headers: { ...headers, Authorization: "Bearer " + created.editorToken },
    body: JSON.stringify({ event: { ...event, name: "Updated" }, revision: 2 }),
  })).status, 200);
  const revoked = await fetch(`${resource}/person-consents/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { ...headers, ...eventOwner },
    body: JSON.stringify({ ownerToken }),
  });
  assert.equal(revoked.status, 200);
  assert.deepEqual(await revoked.json(), { revision: 4, changed: true });
  assert.equal((await fetch(resource, {
    method: "PUT",
    headers: { ...headers, Authorization: "Bearer " + created.editorToken },
    body: JSON.stringify({ event: { ...event, name: "Latest" }, revision: 4 }),
  })).status, 200);
  const noOpRevoke = await fetch(`${resource}/person-consents/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { ...headers, ...eventOwner },
    body: JSON.stringify({ ownerToken }),
  });
  assert.deepEqual(await noOpRevoke.json(), { revision: 5, changed: false });
  assert.equal((await fetch(resource, {
    method: "PUT",
    headers: { ...headers, Authorization: "Bearer " + created.editorToken },
    body: JSON.stringify({ event: { ...event, name: "Stale" }, revision: 4, personTokens: { [id]: ownerToken }, personConsents: [id] }),
  })).status, 409);
  const latest = await (await fetch(resource, {
    headers: { Authorization: "Bearer " + created.ownerToken },
  })).json();
  assert.equal(latest.event.name, "Latest");
  assert.deepEqual(latest.personConsents, []);
  assert.equal((await fetch(`${resource}/garmin-position`, {
    method: "POST",
    headers: { ...headers, Authorization: "Bearer " + token },
    body: JSON.stringify({ longitude: 8.5, latitude: 47.3 }),
  })).status, 401);
});

test("person credentials and participant limits are validated on event writes", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "grouptrack-"));
  const running = await startServer(await findFreePort(), dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    await rm(dataDirectory, { recursive: true, force: true });
  });
  const id = `participant-${randomUUID()}`;
  const unknownId = `participant-${randomUUID()}`;
  const ownerToken = randomBytes(32).toString("hex");
  const headers = { "Content-Type": "application/json" };
  const registration = await fetch(`${running.url}/api/people`, {
    method: "POST", headers, body: JSON.stringify({ id, ownerToken }),
  });
  assert.equal(registration.status, 201);
  assert.deepEqual(await registration.json(), { ownerToken });
  const event = {
    name: "Test", status: "live", route: [], pois: [],
    participants: [{ id, name: "Alex" }, { id: unknownId, name: "Sam" }],
  };
  const create = (data, personTokens, personConsents) => fetch(`${running.url}/api/shared-events`, {
    method: "POST", headers, body: JSON.stringify({ event: data, personTokens, personConsents }),
  });
  assert.equal((await create(event, { [id]: ownerToken })).status, 403);
  assert.equal((await create(event, { [id]: [ownerToken] }, [id])).status, 403);
  assert.equal((await create(event, { [id]: "a".repeat(64) }, [id])).status, 403);
  assert.equal((await create(event, { [`participant-${randomUUID()}`]: ownerToken }, ["participant-other"])).status, 403);
  const created = await (await create(event, { [unknownId]: "a".repeat(64) }, [unknownId])).json();
  assert.ok(created.id);
  const resource = `${running.url}/api/shared-events/${created.id}`;
  const put = (data, personTokens, personConsents) => fetch(resource, {
    method: "PUT", headers: { ...headers, Authorization: "Bearer " + created.editorToken },
    body: JSON.stringify({ event: data, revision: 1, personTokens, personConsents }),
  });
  assert.equal((await put(event, { [id]: [ownerToken] }, [id])).status, 403);
  const oversized = { ...event, participants: Array.from({ length: 101 }, (_, index) => ({ id: `${index}`, name: "Person" })) };
  const createResponse = await create(oversized);
  assert.equal(createResponse.status, 400);
  assert.match((await createResponse.json()).error, /100/);
  const updateResponse = await put(oversized);
  assert.equal(updateResponse.status, 400);
  assert.match((await updateResponse.json()).error, /100/);
});

test("person registration requires a private client credential and supports safe retries", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "grouptrack-"));
  const running = await startServer(await findFreePort(), dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    await rm(dataDirectory, { recursive: true, force: true });
  });
  const id = `participant-${randomUUID()}`;
  const url = `${running.url}/api/people`;
  const headers = { "Content-Type": "application/json" };
  assert.equal((await fetch(url, {
    method: "POST", headers, body: JSON.stringify({ id }),
  })).status, 400);
  const ownerToken = randomBytes(32).toString("hex");
  const register = () => fetch(url, {
    method: "POST", headers, body: JSON.stringify({ id, ownerToken }),
  });
  const initial = await register();
  assert.equal(initial.status, 201);
  assert.deepEqual(await initial.json(), { ownerToken });
  const retry = await register();
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { ownerToken });
  assert.equal((await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ id, ownerToken: randomBytes(32).toString("hex") }),
  })).status, 409);
  assert.equal((await fetch(`${running.url}/api/people/${id}/token`, {
    method: "POST",
    headers: { Authorization: "Bearer " + ownerToken },
  })).status, 201);
});

test("person registration does not consume the event creation quota", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "grouptrack-"));
  const running = await startServer(await findFreePort(), dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    await rm(dataDirectory, { recursive: true, force: true });
  });
  const headers = { "Content-Type": "application/json" };
  const event = { name: "Test", route: [], pois: [], participants: [] };
  assert.equal((await fetch(`${running.url}/api/shared-events`, {
    method: "POST", headers, body: JSON.stringify({ event }),
  })).status, 201);
  for (let index = 0; index < 10; index += 1) {
    assert.equal((await fetch(`${running.url}/api/people`, {
      method: "POST", headers, body: JSON.stringify({
        id: `participant-${randomUUID()}`,
        ownerToken: randomBytes(32).toString("hex"),
      }),
    })).status, 201);
  }
});

test("concurrent person token rotation and revocation cannot restore the old token", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "grouptrack-"));
  const running = await startServer(await findFreePort(), dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    await rm(dataDirectory, { recursive: true, force: true });
  });
  const id = `participant-${randomUUID()}`;
  const ownerToken = randomBytes(32).toString("hex");
  const headers = { Authorization: "Bearer " + ownerToken };
  const url = `${running.url}/api/people/${id}/token`;
  assert.equal((await fetch(`${running.url}/api/people`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, ownerToken }),
  })).status, 201);
  const old = await (await fetch(url, { method: "POST", headers })).json();
  const [rotation, revocation] = await Promise.all([
    fetch(url, { method: "POST", headers }),
    fetch(url, { method: "DELETE", headers }),
  ]);
  assert.equal(rotation.status, 201);
  assert.equal(revocation.status, 204);
  assert.equal((await fetch(`${running.url}/api/garmin-position`, {
    method: "POST",
    headers: { Authorization: "Bearer " + old.token, "Content-Type": "application/json" },
    body: JSON.stringify({ longitude: 8.5, latitude: 47.3 }),
  })).status, 401);
});

test("event edits and Garmin positions serialize revisions", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "grouptrack-"));
  const running = await startServer(await findFreePort(), dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    await rm(dataDirectory, { recursive: true, force: true });
  });
  const headers = { "Content-Type": "application/json" };
  const event = {
    name: "Test", status: "live", route: [], pois: [],
    participants: [{ id: "runner", name: "Alex", position: null, track: [] }],
  };
  const created = await (await fetch(`${running.url}/api/shared-events`, {
    method: "POST", headers, body: JSON.stringify({ event }),
  })).json();
  const resource = `${running.url}/api/shared-events/${created.id}`;
  const issued = await fetch(`${resource}/garmin-token`, {
    method: "POST",
    headers: { ...headers, Authorization: "Bearer " + created.ownerToken },
    body: JSON.stringify({ participantId: "runner" }),
  });
  const { token } = await issued.json();
  const [position, edit] = await Promise.all([
    fetch(`${resource}/garmin-position`, {
      method: "POST",
      headers: { ...headers, Authorization: "Bearer " + token },
      body: JSON.stringify({ longitude: 8.5, latitude: 47.3 }),
    }),
    fetch(resource, {
      method: "PUT",
      headers: { ...headers, Authorization: "Bearer " + created.editorToken },
      body: JSON.stringify({ event: { ...event, name: "Updated" }, revision: 1 }),
    }),
  ]);
  assert.equal(position.status, 200);
  assert.ok([200, 409].includes(edit.status));
  const latest = await (await fetch(resource, {
    headers: { Authorization: "Bearer " + created.viewerToken },
  })).json();
  assert.equal(latest.revision, edit.status === 200 ? 3 : 2);
  assert.deepEqual(latest.event.participants[0].position, [8.5, 47.3]);
  assert.equal(latest.event.name, edit.status === 200 ? "Updated" : "Test");
});

test("overlapping writes acknowledge their own revisions", async (t) => {
  const dataDirectory = await mkdtemp(join(tmpdir(), "grouptrack-"));
  const running = await startServer(await findFreePort(), dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    await rm(dataDirectory, { recursive: true, force: true });
  });
  const event = { name: "Test", status: "live", route: [], pois: [], participants: [] };
  const created = await (await fetch(`${running.url}/api/shared-events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event }),
  })).json();
  const resource = `${running.url}/api/shared-events/${created.id}`;
  const put = (revision) => fetch(resource, {
    method: "PUT",
    headers: { Authorization: "Bearer " + created.editorToken, "Content-Type": "application/json" },
    body: JSON.stringify({ event, revision }),
  });

  for (let revision = 1; revision <= 39; revision += 2) {
    const [first, second] = await Promise.all([put(revision), put(revision + 1)]);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { revision: revision + 1 });
    const acceptedSecond = second.status === 409 ? await put(revision + 1) : second;
    assert.equal(acceptedSecond.status, 200);
    assert.deepEqual(await acceptedSecond.json(), { revision: revision + 2 });
  }
});
