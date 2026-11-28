#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { probeCodex } from "@agent-room/protocol/codex";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { createServer } from "node:http";
import { isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { checkRepository, probeWorker } from "../src/workflow.ts";

const port = Number(process.env.AGENT_ROOM_CONNECTOR_PORT ?? 47837);
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const packageDir = fileURLToPath(new URL("../", import.meta.url));
const worker = process.env.AGENT_ROOM_WORKER;
const quick = process.argv.slice(2).filter((argument) => argument !== "--");

const connections = new Map();
const page = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Room Connector</title>
<h1>Start your local agent</h1>
<p id="room"></p>
<p>This connects your signed-in Codex to the room shown below. A contributor can edit and push task branches. A host can inspect and review the shared repository using local Git credentials. Approve only a room you trust.</p>
<button id="start" disabled>Start agent</button>
<p id="status" role="status"></p>
<script src="/launch.js" defer></script></html>`;

const script = `
const params = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, "", location.pathname);
const config = Object.fromEntries(params);
const room = document.querySelector("#room");
const start = document.querySelector("#start");
const status = document.querySelector("#status");
room.textContent = config.server && config.ticket
  ? "Connect to " + config.server
  : "Open this page with Start local agent in your room.";
start.disabled = !config.server || !config.ticket;
start.onclick = async () => {
  start.disabled = true;
  status.textContent = "Checking Codex and repository access…";
  try {
    const response = await fetch("/launch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    });
    if (!response.ok) throw new Error(await response.text());
    status.textContent = "Codex is connected. Return to the room to join the call.";
  } catch (error) {
    status.textContent = error.message;
    start.disabled = false;
  }
};
`;

function parseSetup({ server, ticket }) {
  const url = new URL(server);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (server !== url.origin || (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))
      || typeof ticket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) {
    throw new Error("Invalid setup details. Copy a fresh command or open setup from your room.");
  }
  return { server, ticket };
}

async function setupRequest({ server, ticket }, action) {
  const reply = await fetch(new URL(`/api/setup/${action}`, server), {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ticket }), signal: AbortSignal.timeout(10_000), redirect: "error",
  });
  const account = await reply.json();
  if (!reply.ok) throw new Error(account.message ?? "Agent Room setup failed");
  return account;
}

async function connectSetup(setup) {
  const details = await setupRequest(setup, "inspect");
  import.meta.resolve("tsx");
  if (typeof details.repository !== "string" || typeof details.contributor !== "boolean") {
    throw new Error("The room has no shared repository.");
  }
  if (details.contributor && worker) {
    if (!isAbsolute(worker)) throw new Error("AGENT_ROOM_WORKER must be an absolute executable path.");
    await access(worker, constants.X_OK);
    await probeWorker(worker, randomUUID());
  } else {
    await probeCodex();
  }
  await checkRepository(details.repository, details.contributor, packageDir);
  const account = await setupRequest(setup, "redeem");
  const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (!idPattern.test(account.roomId) || (account.deviceId !== undefined && !idPattern.test(account.deviceId))
      || typeof account.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(account.token)) {
    throw new Error("The room returned invalid connection details.");
  }
  return launch({ server: setup.server, roomId: account.roomId, deviceId: account.deviceId, token: account.token });
}

const launches = new Map();

function launch(config) {
  const key = JSON.stringify([config.server, config.roomId, config.deviceId ?? "host"]);
  if (launches.has(key)) return launches.get(key);
  if (connections.has(key)) return;
  const pending = startConnector(config, key).finally(() => launches.delete(key));
  launches.set(key, pending);
  return pending;
}

async function startConnector(config, key) {
  const { server, roomId, deviceId, token } = config;
  const child = spawn(process.execPath, ["--import", "tsx", deviceId ? "src/index.ts" : "src/reviewer.ts"], {
    cwd: packageDir,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    env: {
      ...process.env,
      AGENT_ROOM_SERVER: server,
      AGENT_ROOM_ID: roomId,
      ...(deviceId ? {
        AGENT_ROOM_DEVICE_ID: deviceId, AGENT_ROOM_DEVICE_TOKEN: token,
        AGENT_ROOM_INBOX: join(process.env.AGENT_ROOM_CONNECTOR_STATE_DIR ?? join(homedir(), ".agent-room"), roomId, `inbox-${deviceId}.json`),
      } : { AGENT_ROOM_OWNER_TOKEN: token }),
    },
  });
  connections.set(key, child);
  child.once("exit", () => connections.delete(key));
  child.once("error", () => connections.delete(key));
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error("Timed out waiting for Codex and Git checks. See the connector terminal.")), 60_000);
      const onMessage = (message) => {
        if (message?.type === "agent-room.ready") finish();
        if (message?.type === "agent-room.start-error") finish(new Error(message.message));
      };
      const onExit = () => finish(new Error("The connector stopped before it became ready. Check its terminal."));
      function finish(error) {
        clearTimeout(timer);
        child.off("message", onMessage);
        child.off("exit", onExit);
        child.off("error", finish);
        if (error) reject(error);
        else resolve();
      }
      child.on("message", onMessage);
      child.once("exit", onExit);
      child.once("error", finish);
    });
  } catch (error) {
    child.kill();
    throw error;
  }
}

const service = createServer(async (request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (request.headers.host !== host) {
    response.writeHead(403).end();
    return;
  }
  if (request.method === "GET" && request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page);
  } else if (request.method === "GET" && request.url === "/launch.js") {
    response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" }).end(script);
  } else if (request.method === "POST" && request.url === "/launch") {
    if (request.headers.origin !== origin || request.headers["content-type"] !== "application/json") {
      response.writeHead(403).end();
      return;
    }
    let body = "";
    try {
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 4096) {
          response.writeHead(413).end();
          return;
        }
      }
      await connectSetup(parseSetup(JSON.parse(body)));
      response.writeHead(204).end();
    } catch (error) {
      response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end(
        error instanceof SyntaxError || error instanceof TypeError ? "Invalid connection details." : error.message,
      );
    }
  } else {
    response.writeHead(404).end();
  }
});

service.on("error", (error) => {
  console.error(`Could not start the local connector: ${error.message}`);
  process.exitCode = 1;
});
if (quick.length) {
  try {
    if (quick.length !== 2) throw new Error("Usage: pnpm connector <room origin> <setup ticket>");
    await connectSetup(parseSetup({ server: quick[0], ticket: quick[1] }));
    console.log("Codex is connected to Agent Room. Keep this terminal open.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
} else {
  service.listen(port, "127.0.0.1", () => console.log(`Agent Room connector listening at ${origin}`));
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    service.close();
    for (const child of connections.values()) child.kill();
  });
}
