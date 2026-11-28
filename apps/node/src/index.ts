import WebSocket from "ws";
import { serverMessageSchema } from "@agent-room/protocol";
import { roomClient, runAssignment, type Assignment } from "./workflow.js";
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

function connect() {
  const url = new URL("/ws", config.server.replace(/^http/, "ws"));
  const socket = new WebSocket(url);

  socket.on("open", () => {
    retry = 1_000;
    socket.send(JSON.stringify({ type: "device.hello", roomId: config.roomId, deviceId: config.deviceId, deviceToken: config.deviceToken }));
    heartbeat = setInterval(() => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "device.heartbeat", at: new Date().toISOString() }));
    }, 10_000);
  });

  socket.on("message", async (raw) => {
    try {
      const parsed = serverMessageSchema.safeParse(JSON.parse(raw.toString()));
      if (!parsed.success) return console.error("Received an invalid server message");
      const message = parsed.data;
      if (message.type === "room.welcome") {
        console.log(`Connected to room ${message.roomId}`);
        if (adapter) await recover();
      }
      if (message.type === "error") console.error(`${message.code}: ${message.message}`);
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
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 30_000);
  });

  socket.on("error", (error) => console.error(`Connection error: ${error.message}`));
}

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

connect();
