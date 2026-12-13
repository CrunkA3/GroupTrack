import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
