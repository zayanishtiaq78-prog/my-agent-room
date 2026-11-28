#!/usr/bin/env node
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { createServer } from "node:http";
import { isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const host = "127.0.0.1:47837";
const origin = `http://${host}`;
const packageDir = fileURLToPath(new URL("../", import.meta.url));
const worker = process.env.AGENT_ROOM_WORKER;

if (!worker || !isAbsolute(worker)) {
  console.error("Set AGENT_ROOM_WORKER to the absolute path of your executable agent adapter.");
  process.exit(1);
}
try {
  await access(worker, constants.X_OK);
} catch {
  console.error("The configured agent adapter is missing or is not executable.");
  process.exit(1);
}

const connections = new Map();
const page = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agent Room Connector</title>
<h1>Start your local agent</h1>
<p id="room"></p>
<p>Your configured agent can work on assignments from this room using your local credentials.</p>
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
room.textContent = config.server && config.roomId
  ? "Room " + config.roomId + " at " + config.server
  : "Open this page with Start local agent in your room.";
start.disabled = !config.server || !config.roomId || !config.deviceId || !config.token;
start.onclick = async () => {
  start.disabled = true;
  try {
    const response = await fetch("/launch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    });
    if (!response.ok) throw new Error(await response.text());
    status.textContent = "Connector launched. Return to the room to check agent readiness.";
  } catch (error) {
    status.textContent = error.message;
    start.disabled = false;
  }
};
`;

function parseConfig(input) {
  const { server, roomId, deviceId, token } = JSON.parse(input);
  const url = new URL(server);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const idPattern = /^[a-f0-9-]{36}$/i;
  if (server !== url.origin || (url.protocol !== "https:" && !(loopback && url.protocol === "http:"))
      || typeof roomId !== "string" || !idPattern.test(roomId)
      || typeof deviceId !== "string" || !idPattern.test(deviceId)
      || typeof token !== "string" || !/^[\w-]{16,256}$/.test(token)) {
    throw new Error("Invalid connection details. Use a local or HTTPS Agent Room URL.");
  }
  return { server, roomId, deviceId, token };
}

async function launch(config) {
  const { server, roomId, deviceId, token } = config;
  const key = JSON.stringify([server, roomId, deviceId]);
  if (connections.has(key)) return;
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: packageDir,
    stdio: ["ignore", "inherit", "inherit"],
    env: {
      ...process.env,
      AGENT_ROOM_SERVER: server,
      AGENT_ROOM_ID: roomId,
      AGENT_ROOM_DEVICE_ID: deviceId,
      AGENT_ROOM_DEVICE_TOKEN: token,
      AGENT_ROOM_INBOX: join(homedir(), ".agent-room", roomId, `inbox-${deviceId}.json`),
    },
  });
  connections.set(key, child);
  child.once("exit", () => connections.delete(key));
  child.once("error", () => connections.delete(key));
  await new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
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
      await launch(parseConfig(body));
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
service.listen(47837, "127.0.0.1", () => console.log(`Agent Room connector listening at ${origin}`));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    service.close();
    for (const child of connections.values()) child.kill();
  });
}
