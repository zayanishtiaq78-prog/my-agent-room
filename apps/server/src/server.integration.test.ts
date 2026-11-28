import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workerReadinessProof, type ServerMessage } from "@agent-room/protocol";
import { buildApp } from "./index.js";

const openSockets: WebSocket[] = [];

afterEach(() => {
  for (const socket of openSockets.splice(0)) socket.close();
});

function messages(socket: WebSocket) {
  const received: ServerMessage[] = [];
  socket.addEventListener("message", (event) => received.push(JSON.parse(String(event.data)) as ServerMessage));
  return {
    received,
    async waitFor(type: ServerMessage["type"]) {
      const existing = received.find((message) => message.type === type);
      if (existing) return existing;
      return new Promise<ServerMessage>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), 2_000);
        socket.addEventListener("message", function listener(event) {
          const message = JSON.parse(String(event.data)) as ServerMessage;
          if (message.type !== type) return;
          clearTimeout(timeout);
          socket.removeEventListener("message", listener);
          resolve(message);
        });
      });
    },
  };
}

async function connect(url: string, credentials: { roomId: string; deviceId: string; deviceToken: string }) {
  const socket = new WebSocket(url.replace(/^http/, "ws") + "/ws");
  openSockets.push(socket);
  const inbox = messages(socket);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("WebSocket connection failed")), { once: true });
  });
  socket.send(JSON.stringify({ type: "device.hello", ...credentials }));
  await inbox.waitFor("room.welcome");
  return { socket, inbox };
}

describe("two-device federation", () => {
  it("welcomes two devices and delivers a task only to its device-scoped session", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agent-room-integration-"));
    const app = await buildApp(join(directory, "state.json"), { logger: false });
    const address = await app.listen({ host: "127.0.0.1", port: 0 });

    try {
      const roomResponse = await fetch(`${address}/api/rooms`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ goal: "Prove federation", ownerName: "Owner" }),
      });
      const room = await roomResponse.json() as { roomId: string; joinCode: string; adminToken: string };

      const register = async (name: string) => {
        const response = await fetch(`${address}/api/rooms/${room.roomId}/devices`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({
            joinCode: room.joinCode, name, ownerName: name,
            sessions: [{ id: "lead", name: "Lead", role: "lead", runtime: "codex" }],
          }),
        });
        expect(response.status).toBe(201);
        return response.json() as Promise<{ deviceId: string; deviceToken: string }>;
      };
      const deviceA = await register("Device A");
      const deviceB = await register("Device B");
      const connectionA = await connect(address, { roomId: room.roomId, ...deviceA });
      const connectionB = await connect(address, { roomId: room.roomId, ...deviceB });

      const taskResponse = await fetch(`${address}/api/rooms/${room.roomId}/tasks`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${room.adminToken}` },
        body: JSON.stringify({
          title: "Device B task", description: "Deliver only to B",
          targetDeviceId: deviceB.deviceId, targetSessionId: "lead",
        }),
      });

      expect(taskResponse.status).toBe(201);
      const task = await taskResponse.json() as { id: string; commandId: string; targetSessionId: string };
      const assigned = await connectionB.inbox.waitFor("task.assigned");
      expect(assigned).toMatchObject({
        type: "task.assigned",
        task: { targetDeviceId: deviceB.deviceId, targetSessionId: "lead" },
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(connectionA.inbox.received.some((message) => message.type === "task.assigned")).toBe(false);

      connectionA.socket.send(JSON.stringify({
        type: "task.acknowledged", commandId: task.commandId, taskId: task.id,
        sessionId: task.targetSessionId, at: new Date().toISOString(),
      }));
      await expect(connectionA.inbox.waitFor("error")).resolves.toMatchObject({
        type: "error", code: "unauthorized_acknowledgement",
      });
      const snapshotResponse = await fetch(`${address}/api/rooms/${room.roomId}`, {
        headers: { authorization: `Bearer ${room.adminToken}` },
      });
      const snapshot = await snapshotResponse.json() as { tasks: Array<{ status: string }> };
      expect(snapshot.tasks[0]?.status).toBe("assigned");
    } finally {
      await app.close();
    }
  });

  it("persists an offline task and replays it with stable IDs when the target reconnects", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agent-room-integration-"));
    const filePath = join(directory, "state.json");
    let app = await buildApp(filePath, { logger: false });
    let address = await app.listen({ host: "127.0.0.1", port: 0 });

    try {
      const roomResponse = await fetch(`${address}/api/rooms`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ goal: "Prove replay", ownerName: "Owner" }),
      });
      const room = await roomResponse.json() as { roomId: string; joinCode: string; adminToken: string };
      const deviceResponse = await fetch(`${address}/api/rooms/${room.roomId}/devices`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          joinCode: room.joinCode, name: "Offline Device B", ownerName: "Owner B",
          sessions: [{ id: "lead", name: "Lead", role: "lead", runtime: "codex" }],
        }),
      });
      const deviceB = await deviceResponse.json() as { deviceId: string; deviceToken: string };

      const taskResponse = await fetch(`${address}/api/rooms/${room.roomId}/tasks`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${room.adminToken}` },
        body: JSON.stringify({
          title: "Offline task", description: "Replay after connect",
          targetDeviceId: deviceB.deviceId, targetSessionId: "lead",
        }),
      });
      const persisted = await taskResponse.json() as { id: string; commandId: string };

      const connectionB = await connect(address, { roomId: room.roomId, ...deviceB });
      const replayed = await connectionB.inbox.waitFor("task.assigned");
      expect(replayed).toMatchObject({
        type: "task.assigned", commandId: persisted.commandId,
        task: { id: persisted.id, targetDeviceId: deviceB.deviceId, targetSessionId: "lead" },
      });

      connectionB.socket.send(JSON.stringify({
        type: "task.acknowledged", commandId: persisted.commandId, taskId: persisted.id,
        sessionId: "lead", at: new Date().toISOString(),
      }));
      await new Promise((resolve) => setTimeout(resolve, 50));
      connectionB.socket.close();
      await new Promise((resolve) => connectionB.socket.addEventListener("close", resolve, { once: true }));
      await app.close();

      app = await buildApp(filePath, { logger: false });
      address = await app.listen({ host: "127.0.0.1", port: 0 });
      const restartedSnapshotResponse = await fetch(`${address}/api/rooms/${room.roomId}`, {
        headers: { authorization: `Bearer ${room.adminToken}` },
      });
      const restartedSnapshot = await restartedSnapshotResponse.json() as {
        devices: Array<{ id: string; status: string }>;
        tasks: Array<{ id: string; status: string }>;
      };
      expect(restartedSnapshot.devices.find((device) => device.id === deviceB.deviceId)?.status).toBe("offline");
      expect(restartedSnapshot.tasks[0]).toMatchObject({ id: persisted.id, status: "acknowledged" });

      const reconnected = await connect(address, { roomId: room.roomId, ...deviceB });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(reconnected.inbox.received.some((message) => message.type === "task.assigned")).toBe(false);
    } finally {
      await app.close();
    }
  });
});

it("dispatches an approved roadmap and returns commit-specific review revisions to the same branch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agent-room-roadmap-"));
  const app = await buildApp(join(directory, "state.json"), { logger: false });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  let socket: WebSocket | undefined;
  try {
    for (const asset of ["/", "/styles.css", "/app.js"]) {
      expect((await app.inject(asset)).statusCode).toBe(200);
    }
    const create = await app.inject({
      method: "POST", url: "/api/rooms",
      payload: { goal: "Build a notes app", ownerName: "Alex", repository: "https://example.com/team/notes.git" },
    });
    expect(create.statusCode).toBe(201);
    const { roomId, adminToken, joinCode } = create.json();
    const url = `/api/rooms/${roomId}`;
    const owner = { authorization: `Bearer ${adminToken}` };
    const post = (path: string, payload: object, headers = owner) =>
      app.inject({ method: "POST", url: `${url}${path}`, headers, payload });

    const registration = await post("/devices", {
      joinCode, name: "Mira", ownerName: "Sam",
      sessions: [{ id: "local", name: "Mira", role: "Contributor", runtime: "other", capabilities: ["general"] }],
    });
    expect(registration.statusCode).toBe(201);
    const { deviceId, deviceToken } = registration.json();
    const device = { authorization: `Bearer ${deviceToken}`, "x-agent-device": deviceId };
    const connection = await connect(address, { roomId, deviceId, deviceToken });
    socket = connection.socket;
    expect((await post("/roadmap", { prompt: "Build a notes app" })).statusCode).toBe(200);
    expect(connection.inbox.received.some((event) => event.type === "task.assigned")).toBe(false);
    expect((await post("/execution", { action: "approve" })).statusCode).toBe(200);
    const assigned = await connection.inbox.waitFor("task.assigned");
    if (assigned.type !== "task.assigned") throw new Error("Expected assignment");
    expect(assigned.task.branch).toMatch(/^agent-room\//);
    expect(assigned.task.repository).toBe("https://example.com/team/notes.git");

    const path = `/tasks/${assigned.task.id}`;
    const commit = "a".repeat(40);
    expect((await post(`${path}/progress`, { status: "review", summary: "Ready for review", commit }, device)).statusCode).toBe(200);
    expect((await post(`${path}/review`, { decision: "revise", feedback: "Handle empty notes", commit: "b".repeat(40) })).statusCode).toBe(400);
    const revised = new Promise<ServerMessage>((resolve) => {
      socket!.addEventListener("message", (event) => resolve(JSON.parse(String(event.data))), { once: true });
    });
    expect((await post(`${path}/review`, { decision: "revise", feedback: "Handle empty notes", commit })).statusCode).toBe(200);
    expect(await revised).toMatchObject({
      type: "task.assigned",
      task: { id: assigned.task.id, branch: assigned.task.branch, description: expect.stringContaining("Handle empty notes") },
    });
    expect((await post(`${path}/progress`, { status: "review", summary: "Retried", commit, commandId: assigned.commandId }, device)).statusCode).toBe(400);
    expect((await post("/chat", { text: "I’m working on the revision." }, device)).statusCode).toBe(200);
    const snapshot = (await app.inject({ url, headers: device })).json();
    expect(snapshot.messages.map((message: { text: string }) => message.text)).toContain("I’m working on the revision.");
  } finally {
    socket?.close();
    await app.close();
  }
});

it("queues token exhaustion while paused and hands off only to a compatible agent on another device", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agent-room-handoff-"));
  const app = await buildApp(join(directory, "state.json"), { logger: false });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const connected: WebSocket[] = [];
  try {
    const create = await app.inject({
      method: "POST", url: "/api/rooms",
      payload: { goal: "Build notes", ownerName: "Host", repository: "https://example.com/notes.git" },
    });
    const { roomId, adminToken, joinCode } = create.json();
    const url = `/api/rooms/${roomId}`;
    const owner = { authorization: `Bearer ${adminToken}` };
    const post = (path: string, payload: object, headers = owner) =>
      app.inject({ method: "POST", url: url + path, headers, payload });
    const register = async (name: string, capabilities: string[], extraSession = false) => {
      const session = { id: "local", name, role: "Contributor", runtime: "other", capabilities };
      const result = (await post("/devices", {
        joinCode, name, ownerName: name, sessions: extraSession ? [session, { ...session, id: "second" }] : [session],
      })).json();
      const { deviceId, deviceToken } = result;
      const connection = await connect(address, { roomId, deviceId, deviceToken });
      connected.push(connection.socket);
      return { ...connection, deviceId, headers: { authorization: `Bearer ${deviceToken}`, "x-agent-device": deviceId } };
    };

    const first = await register("First device", ["backend"], true);
    expect((await post("/roadmap", { prompt: "Build notes" })).statusCode).toBe(200);
    expect((await post("/execution", { action: "approve" })).statusCode).toBe(200);
    const original = await first.inbox.waitFor("task.assigned");
    if (original.type !== "task.assigned") throw new Error("Expected assignment");
    const path = `/tasks/${original.task.id}`;
    const commit = "a".repeat(40);
    const handoff = { commandId: original.commandId, summary: "Finish the API", commit };

    const incompatible = await register("UI device", ["frontend"]);
    expect((await post(path + "/handoff", handoff, incompatible.headers)).statusCode).toBe(400);
    expect((await post("/execution", { action: "pause" })).statusCode).toBe(200);
    expect((await post(path + "/handoff", handoff, first.headers)).statusCode).toBe(200);
    const replacement = await register("Replacement", ["backend"]);
    const state = (await app.inject({ url, headers: owner })).json();
    expect(state.tasks.find((task: { id: string }) => task.id === original.task.id).status).toBe("waiting_for_agent");
    expect(replacement.inbox.received.some((message) => message.type === "task.assigned")).toBe(false);
    expect((await post("/execution", { action: "approve" })).statusCode).toBe(200);
    const reassigned = await replacement.inbox.waitFor("task.assigned");
    expect(reassigned).toMatchObject({
      type: "task.assigned",
      task: { id: original.task.id, targetDeviceId: replacement.deviceId, checkpoint: { branch: original.task.branch, commit } },
    });
    if (reassigned.type !== "task.assigned") throw new Error("Expected handoff");
    expect(reassigned.commandId).not.toBe(original.commandId);
    expect(reassigned.task.branch).not.toBe(original.task.branch);
    expect((await post(path + "/handoff", handoff, first.headers)).statusCode).toBe(200);
    expect((await post(path + "/progress", { status: "review", summary: "Stale", commit }, first.headers)).statusCode).toBe(401);
    expect((await post(path + "/progress", { status: "review", summary: "Ready", commit }, replacement.headers)).statusCode).toBe(200);
    expect((await post(path + "/review", { decision: "approve", feedback: "Passed", commit }, replacement.headers)).statusCode).toBe(401);
    expect((await post(path + "/review", { decision: "approve", feedback: "Passed", commit })).statusCode).toBe(200);
  } finally {
    for (const socket of connected) socket.close();
    await app.close();
  }
});

it("opens a team call only for the host after every joined computer connects one ready worker", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agent-room-lobby-"));
  const hostMachineId = randomUUID();
  const machineFile = join(directory, "machine-id");
  await writeFile(machineFile, hostMachineId);
  vi.stubEnv("AGENT_ROOM_MACHINE_ID_FILE", machineFile);
  const model = createServer((request, response) => {
    response.writeHead(request.method === "POST" && request.url === "/api/show" ? 200 : 404);
    response.end("{}");
  });
  await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
  const modelAddress = model.address();
  if (!modelAddress || typeof modelAddress === "string") throw new Error("Expected model port");
  vi.stubEnv("AGENT_ROOM_OLLAMA_URL", `http://127.0.0.1:${modelAddress.port}`);
  const app = await buildApp(join(directory, "state.json"), { logger: false });
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const sockets: WebSocket[] = [];
  try {
    const payload = { lobby: true, goal: "Build notes", ownerName: "Host" };
    expect((await app.inject({ method: "POST", url: "/api/rooms", payload })).statusCode).toBe(400);
    const room = (await app.inject({
      method: "POST", url: "/api/rooms", payload: { ...payload, repository: "https://example.com/notes.git" },
    })).json();
    const url = `/api/rooms/${room.roomId}`;
    const owner = { authorization: `Bearer ${room.adminToken}` };
    const post = (route: string, data = {}, headers = owner) =>
      app.inject({ method: "POST", url: url + route, headers, payload: data });
    const register = (name: string, count = 1) => post("/devices", {
      joinCode: room.joinCode, name, ownerName: name,
      sessions: Array.from({ length: count }, (_, index) => ({
        id: String(index), name, role: "Contributor", runtime: "other", capabilities: ["general"],
      })),
    });
    const start = () => post("/start");
    expect((await start()).json().error).toBe("agents_not_ready");
    expect((await post("/roadmap", { prompt: "Build notes" })).json().error).toBe("call_not_started");
    expect((await register("Too many agents", 2)).json().error).toBe("one_agent_per_device");

    const first = (await register("Rae")).json();
    const second = (await register("Lee")).json();
    const third = (await register("Jo")).json();
    const begin = async (device: typeof first, machineId?: string) => {
      const socket = new WebSocket(address.replace(/^http/, "ws") + "/ws");
      sockets.push(socket);
      const inbox = messages(socket);
      await new Promise<void>((resolve) => socket.addEventListener("open", () => resolve(), { once: true }));
      // The legacy flag cannot make this socket ready.
      socket.send(JSON.stringify({ type: "device.hello", roomId: room.roomId, ...device, machineId, workerReady: true }));
      return { socket, inbox };
    };
    const prove = async (device: Awaited<ReturnType<typeof begin>>, proof?: string) => {
      const challenge = await device.inbox.waitFor("worker.challenge");
      if (challenge.type !== "worker.challenge") throw new Error("Expected worker challenge");
      const response = proof ?? workerReadinessProof(challenge.nonce);
      device.socket.send(JSON.stringify({ type: "worker.readiness", proof: response }));
      return response;
    };
    const firstMachineId = randomUUID();
    const hostDevice = await begin(first, hostMachineId);
    await prove(hostDevice);
    expect(await hostDevice.inbox.waitFor("error")).toMatchObject({ code: "host_machine" });
    const missingMachine = await begin(first);
    expect(await missingMachine.inbox.waitFor("error")).toMatchObject({ code: "worker_required" });

    const firstConnection = await begin(first, firstMachineId);
    await firstConnection.inbox.waitFor("worker.challenge");
    expect((await start()).json().error).toBe("agents_not_ready");
    const firstProof = await prove(firstConnection);
    await firstConnection.inbox.waitFor("room.welcome");
    const duplicateInstallation = await begin(second, firstMachineId);
    await prove(duplicateInstallation);
    expect(await duplicateInstallation.inbox.waitFor("error")).toMatchObject({ code: "machine_registered" });
    const replay = await begin(second, randomUUID());
    await prove(replay, firstProof);
    expect(await replay.inbox.waitFor("error")).toMatchObject({ code: "invalid_worker_proof" });
    expect((await start()).json().error).toBe("agents_not_ready");

    const secondConnection = await begin(second, randomUUID());
    await prove(secondConnection);
    await secondConnection.inbox.waitFor("room.welcome");
    const thirdConnection = await begin(third, randomUUID());
    await prove(thirdConnection);
    await thirdConnection.inbox.waitFor("room.welcome");
    expect((await post("/start", {}, { authorization: `Bearer ${first.deviceToken}` })).statusCode).toBe(401);
    vi.stubEnv("AGENT_ROOM_OLLAMA_URL", "");
    expect((await start()).json().error).toBe("host_model_required");
    vi.stubEnv("AGENT_ROOM_OLLAMA_URL", `http://127.0.0.1:${modelAddress.port}`);
    expect((await start()).statusCode).toBe(200);
    const snapshot = (await app.inject({ url, headers: owner })).json();
    expect(snapshot.callStartedAt).toBeTruthy();
    expect(snapshot.devices).toHaveLength(3);
    expect(snapshot.devices.every((device: { workerReady: boolean; joinedCall: boolean }) => device.workerReady && device.joinedCall)).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain(firstMachineId);

    const firstHeaders = { authorization: `Bearer ${first.deviceToken}`, "x-agent-device": first.deviceId };
    expect((await post("/chat", { text: "I’m connected" }, firstHeaders)).statusCode).toBe(200);
    firstConnection.socket.close();
    await vi.waitFor(async () => {
      const view = (await app.inject({ url, headers: firstHeaders })).json();
      expect(view.devices.find((device: { id: string }) => device.id === first.deviceId)).toMatchObject({
        status: "offline", workerReady: false, joinedCall: true,
      });
    });
    expect((await post("/chat", { text: "Disconnected" }, firstHeaders)).json().error).toBe("connector_reconnecting");
    const reconnected = await begin(first, firstMachineId);
    await prove(reconnected);
    await reconnected.inbox.waitFor("room.welcome");
    expect((await post("/chat", { text: "I’m back" }, firstHeaders)).statusCode).toBe(200);
  } finally {
    for (const socket of sockets) socket.close();
    await app.close();
    await new Promise<void>((resolve) => model.close(() => resolve()));
    vi.unstubAllEnvs();
  }
});
