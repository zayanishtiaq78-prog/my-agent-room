import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { isTemporaryRoomError, requestRoomJson } from "../packages/protocol/src/http.mjs";

const source = (await readFile(new URL("./app.js", import.meta.url), "utf8")).replace(/^import .*;\n/, "");
const key = "agent-room-workspace";
const credentials = { roomId: "original", token: "original-token" };
const room = {
  lobby: true, goal: "Fixture", ownerName: "Host", devices: [], tasks: [], messages: [],
  repository: "https://github.com/team/project.git",
};
const flush = () => new Promise(setImmediate);

function browser(fetch, hash = "") {
  const storage = new Map([[key, JSON.stringify(credentials)]]);
  const elements = new Map();
  const intervals = [];
  const get = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        hidden: false, textContent: "", addEventListener(name, callback) { this[name] = callback; },
        showModal() { this.open = true; }, close() { this.open = false; },
        removeAttribute() {}, replaceChildren() {}, append() {}, classList: { add() {} },
      });
    }
    return elements.get(id);
  };
  runInNewContext(source, {
    fetch, isTemporaryRoomError, requestRoomJson: (url, options) => requestRoomJson(url, options, fetch),
    AbortSignal, URL, URLSearchParams, console, navigator: {},
    document: { querySelector: get, createElement: get },
    location: { origin: "http://localhost:8787", pathname: "/", hash }, history: { replaceState() {} },
    sessionStorage: {
      getItem: (name) => storage.get(name), setItem: (name, value) => storage.set(name, value),
      removeItem: (name) => storage.delete(name),
    },
    setInterval: (callback) => intervals.push(callback), setTimeout() {}, clearTimeout() {},
    FormData: class { constructor(form) { return Object.entries(form.values); } },
  });
  return {
    get, saved: () => JSON.parse(storage.get(key)), tick: async () => { intervals[0](); await flush(); },
  };
}

test("temporarily unavailable rooms keep their session and restore automatically", async () => {
  let attempts = 0;
  const page = browser(async (path) => {
    if (path.endsWith("/setup")) return Response.json({ ticket: "fixture" });
    assert.equal(path, "/api/rooms/original");
    if (++attempts === 1) throw new TypeError("offline");
    if (attempts === 2) return new Response("<html>bad gateway</html>", { status: 502 });
    return Response.json(room);
  });
  await flush();
  assert.deepEqual(page.saved(), credentials);
  assert.match(page.get("#restore-problem").textContent, /Could not reach/);
  await page.tick();
  assert.deepEqual(page.saved(), credentials);
  assert.match(page.get("#restore-problem").textContent, /HTTP 502/);
  await page.tick();
  assert.equal(page.get("#lobby").hidden, false);
  assert.equal(page.get("#restore-problem").hidden, true);
});

test("404 keeps credentials and waits for a manual retry", async () => {
  let attempts = 0;
  const page = browser(async (path) => {
    if (path.endsWith("/setup")) return Response.json({ ticket: "fixture" });
    return ++attempts === 1 ? Response.json({ error: "room_not_found" }, { status: 404 }) : Response.json(room);
  });
  await flush();
  await page.tick();
  assert.equal(attempts, 1);
  assert.match(page.get("#restore-problem").textContent, /HTTP 404/);
  assert.deepEqual(page.saved(), credentials);
  page.get("#retry-room").click();
  await flush();
  assert.equal(page.get("#lobby").hidden, false);
});

test("an invitation retains the previous session until new credentials can be saved", async () => {
  let register = 0;
  let reads = 0;
  const page = browser(async (path) => {
    if (path.endsWith("/devices")) {
      return ++register === 1 ? Response.json({ message: "Unavailable" }, { status: 503 })
        : Response.json({ deviceId: "new-device", deviceToken: "new-token" });
    }
    if (path.endsWith("/setup")) return Response.json({ ticket: "fixture" });
    assert.equal(path, "/api/rooms/another");
    return ++reads === 1 ? Response.json({ message: "Unavailable" }, { status: 500 }) : Response.json(room);
  }, "#room=another&invite=fixture");
  const join = () => page.get("#join-room").submit({
    preventDefault() {}, currentTarget: { values: { ownerName: "Demo", name: "Agent", capabilities: "general" } },
    submitter: {},
  });
  assert.deepEqual(page.saved(), credentials);
  join();
  await flush();
  assert.deepEqual(page.saved(), credentials);
  join();
  await flush();
  assert.deepEqual(page.saved(), { roomId: "another", token: "new-token", deviceId: "new-device" });
  assert.match(page.get("#restore-problem").textContent, /HTTP 500/);
  await page.tick();
  assert.equal(page.get("#lobby").hidden, false);
  assert.equal(register, 2);
});
