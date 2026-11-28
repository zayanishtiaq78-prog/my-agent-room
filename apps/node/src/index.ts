import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute } from "node:path";
import WebSocket from "ws";
import { localMachineId, serverMessageSchema } from "@agent-room/protocol";
import { git, probeWorker, roomClient, runAssignment, type Assignment } from "./workflow.js";
import { ReceiptStore } from "./receipt-store.js";

const config = {
  server: required("AGENT_ROOM_SERVER"),
  roomId: required("AGENT_ROOM_ID"),
  deviceId: required("AGENT_ROOM_DEVICE_ID"),
  deviceToken: required("AGENT_ROOM_DEVICE_TOKEN"),
};
const receipts = new ReceiptStore(process.env.AGENT_ROOM_INBOX ?? `data/inbox-${config.deviceId}.json`);
await receipts.load();

const adapter = process.env.AGENT_ROOM_WORKER;
const request = roomClient(config.server, config.roomId, config.deviceToken, config.deviceId);
const scheduled = new Set<string>();
let queue = Promise.resolve();

function schedule(assignment: Assignment) {
  if (!adapter || scheduled.has(assignment.commandId)) return;
  scheduled.add(assignment.commandId);
  queue = queue.then(() => runAssignment(assignment, adapter, request)).catch(console.error);
}

async function recover() {
  const snapshot = await request() as { tasks: Array<{ id: string; commandId: string; status: string }> };
  const pending = new Set(snapshot.tasks.filter((task) =>
    ["assigned", "acknowledged", "coding", "testing"].includes(task.status)).map((task) => task.commandId));
  for (const assignment of receipts.receipts()) {
    if (pending.has(assignment.commandId)) schedule(assignment);
  }
}

let retry = 1_000;
let heartbeat: NodeJS.Timeout | undefined;

async function connect() {
  let machineId: string | undefined;
  try {
    const room = await request() as { lobby?: boolean; repository?: string };
    if (room.lobby) {
      if (!room.repository || !adapter || !isAbsolute(adapter)) {
        throw new Error("Set AGENT_ROOM_WORKER to the absolute path of your local agent executable");
      }
      await access(adapter, constants.X_OK);
      const refs = await git(process.cwd(), "ls-remote", "--exit-code", "--", room.repository, "HEAD");
      if (!refs) throw new Error("The shared repository needs an initial commit");
      try {
        await git(process.cwd(), "push", "--dry-run", "--no-verify", "--porcelain", "--",
          room.repository, `HEAD:refs/heads/agent-room/preflight/${randomUUID()}`);
      } catch (error) {
        throw new Error("Git push preflight failed. Check write access and your Git credentials for the shared repository.", { cause: error });
      }
      machineId = await localMachineId();
    }
  } catch (error) {
    console.error("Connector not ready:", error instanceof Error ? error.message : error);
    if (error instanceof Error && error.cause instanceof Error) console.error(error.cause.message);
    scheduleReconnect();
    return;
  }

  const url = new URL("/ws", config.server.replace(/^http/, "ws"));
  const socket = new WebSocket(url);

  socket.on("open", () => {
    socket.send(JSON.stringify({ type: "device.hello", roomId: config.roomId, deviceId: config.deviceId, deviceToken: config.deviceToken, machineId }));
  });

  socket.on("message", async (raw) => {
    try {
      const parsed = serverMessageSchema.safeParse(JSON.parse(raw.toString()));
      if (!parsed.success) return console.error("Received an invalid server message");
      const message = parsed.data;
      if (message.type === "worker.challenge") {
        if (!adapter || !machineId) {
          socket.close();
          return;
        }
        try {
          const proof = await probeWorker(adapter, message.nonce);
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "worker.readiness", proof }));
        } catch (error) {
          console.error("Connector not ready:", error instanceof Error ? error.message : error);
          socket.close();
        }
        return;
      }
      if (message.type === "room.welcome") {
        heartbeat = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "device.heartbeat", at: new Date().toISOString() }));
        }, 10_000);
        retry = 1_000;
        console.log(`Connected to room ${message.roomId}`);
        if (adapter) await recover();
      }
      if (message.type === "error") {
        console.error(`${message.code}: ${message.message}`);
        if (["host_machine", "machine_registered", "agent_already_running", "worker_required", "invalid_worker_proof"].includes(message.code)) socket.close();
      }
      if (message.type === "task.assigned") {
        await receipts.record(message);
        console.log(`Task assigned to ${message.task.targetSessionId}: ${message.task.title}`);
        socket.send(JSON.stringify({
          type: "task.acknowledged", commandId: message.commandId, taskId: message.task.id,
          sessionId: message.task.targetSessionId, at: new Date().toISOString(),
        }));
        schedule(message);
      }
    } catch (error) {
      console.error(`Failed to durably receive task: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  });

  socket.on("close", () => {
    if (heartbeat) clearInterval(heartbeat);
    scheduleReconnect();
  });

  socket.on("error", (error) => console.error(`Connection error: ${error.message}`));
}

function scheduleReconnect() {
  setTimeout(() => void connect(), retry);
  retry = Math.min(retry * 2, 30_000);
}

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

await connect();
