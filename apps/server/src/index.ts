import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import Fastify, { type FastifyServerOptions } from "fastify";
import websocket from "@fastify/websocket";
import {
  createRoomRequestSchema, createTaskRequestSchema, deviceMessageSchema, registerDeviceRequestSchema,
  chatRequestSchema, executionRequestSchema, handoffRequestSchema, progressRequestSchema, reviewRequestSchema, roadmapRequestSchema,
  type DeviceMessage, workerReadinessProof, type ServerMessage,
} from "@agent-room/protocol";
import { RoomStore, StoreError, type TaskRecord } from "./store.js";

import { checkHostModel, planProject } from "./planner.js";

export async function buildApp(
  filePath = process.env.AGENT_ROOM_DATA ?? "data/state.json",
  options: FastifyServerOptions = { logger: true },
) {
  const store = new RoomStore(filePath);
  await store.load();
  const app = Fastify(options);
  await app.register(websocket);
  const sockets = new Map<string, Set<{ readyState: number; send(data: string): void }>>();
  const sendTask = (task: TaskRecord) => {
    for (const socket of sockets.get(task.targetDeviceId) ?? []) {
      if (socket.readyState === 1) socket.send(JSON.stringify(assignedMessage(task)));
    }
  };
  const dispatch = async (roomId: string) => (await store.dispatch(roomId)).forEach(sendTask);

  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("X-Content-Type-Options", "nosniff");
    return payload;
  });
  for (const [path, file, mime] of [
    ["/", "index.html", "text/html"],
    ["/app.js", "app.js", "text/javascript"],
    ["/styles.css", "styles.css", "text/css"],
  ]) {
    app.get(path!, async (_request, reply) => reply.type(mime!).send(
      await readFile(new URL(`../../../site/${file}`, import.meta.url), "utf8"),
    ));
  }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof StoreError) {
      return reply.code(error.code.startsWith("unauthorized") || error.code === "invalid_join_code" ? 401 : 400)
        .send({ error: error.code, message: error.message });
    }
    if (error && typeof error === "object" && "issues" in error) {
      return reply.code(400).send({ error: "invalid_request", message: "Request validation failed" });
    }
    app.log.error(error);
    return reply.code(500).send({ error: "internal_error", message: "Unexpected server error" });
  });

  app.get("/health", async () => ({ ok: true }));

  app.post("/api/rooms", async (request, reply) => {
    const input = createRoomRequestSchema.parse(request.body);
    return reply.code(201).send(await store.createRoom(input.goal, input.ownerName, input.repository, input.lobby));
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/devices", async (request, reply) => {
    const input = registerDeviceRequestSchema.parse(request.body);
    return reply.code(201).send(await store.registerDevice(request.params.roomId, input));
  });

  app.post<{ Params: { roomId: string; deviceId: string } }>("/api/rooms/:roomId/devices/:deviceId/remove", async (request) => {
    const { roomId, deviceId } = request.params;
    await store.removeWaitingDevice(roomId, bearer(request.headers.authorization), deviceId);
    return { ok: true };
  });

  app.get<{ Params: { roomId: string } }>("/api/rooms/:roomId", async (request) => {
    return store.snapshot(request.params.roomId, bearer(request.headers.authorization), deviceHeader(request.headers["x-agent-device"]));
  });

  app.get<{ Params: { roomId: string } }>("/api/rooms/:roomId/invite", async (request, reply) => {
    const room = store.authenticateAdmin(request.params.roomId, bearer(request.headers.authorization));
    return reply.header("Cache-Control", "no-store").send({ joinCode: room.joinCode });
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/start", async (request) => {
    const token = bearer(request.headers.authorization);
    const room = store.authenticateAdmin(request.params.roomId, token);
    if (room.lobby && !room.callStartedAt) await checkHostModel();
    await store.startCall(request.params.roomId, token);
    return { ok: true };
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/roadmap", async (request) => {
    const token = bearer(request.headers.authorization);
    const room = store.authenticateAdmin(request.params.roomId, token);
    if (room.lobby && !room.callStartedAt) {
      throw new StoreError("call_not_started", "Start the call from the lobby first");
    }
    if (room.lobby) await checkHostModel();
    const { prompt } = roadmapRequestSchema.parse(request.body);
    return store.saveRoadmap(request.params.roomId, token, prompt, await planProject(prompt));
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/execution", async (request) => {
    const { action } = executionRequestSchema.parse(request.body);
    await store.setExecution(request.params.roomId, bearer(request.headers.authorization), action);
    await dispatch(request.params.roomId);
    return { ok: true };
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/chat", async (request) => {
    const { text } = chatRequestSchema.parse(request.body);
    await store.chat(request.params.roomId, bearer(request.headers.authorization), text, deviceHeader(request.headers["x-agent-device"]));
    return { ok: true };
  });

  app.post<{ Params: { roomId: string; taskId: string } }>("/api/rooms/:roomId/tasks/:taskId/progress", async (request) => {
    const deviceId = deviceHeader(request.headers["x-agent-device"]);
    if (!deviceId) throw new StoreError("unauthorized_device", "Missing device ID");
    await store.progress(request.params.roomId, deviceId, bearer(request.headers.authorization), request.params.taskId,
      progressRequestSchema.parse(request.body));
    return { ok: true };
  });

  app.post<{ Params: { roomId: string; taskId: string } }>("/api/rooms/:roomId/tasks/:taskId/handoff", async (request) => {
    const deviceId = deviceHeader(request.headers["x-agent-device"]);
    if (!deviceId) throw new StoreError("unauthorized_device", "Missing device ID");
    await store.handoff(request.params.roomId, deviceId, bearer(request.headers.authorization),
      request.params.taskId, handoffRequestSchema.parse(request.body));
    await dispatch(request.params.roomId);
    return { ok: true };
  });

  app.post<{ Params: { roomId: string; taskId: string } }>("/api/rooms/:roomId/tasks/:taskId/review", async (request) => {
    const task = await store.review(request.params.roomId, bearer(request.headers.authorization), request.params.taskId,
      reviewRequestSchema.parse(request.body));
    if (task.status === "assigned") sendTask(task);
    await dispatch(request.params.roomId);
    return task;
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/tasks", async (request, reply) => {
    const input = createTaskRequestSchema.parse(request.body);
    const { task } = await store.createTask(request.params.roomId, bearer(request.headers.authorization), input);
    sendTask(task);
    return reply.code(201).send(task);
  });

  app.get("/ws", { websocket: true }, (socket) => {
    let authenticated: { roomId: string; deviceId: string; lobby: boolean } | undefined;
    type Hello = Extract<DeviceMessage, { type: "device.hello" }>;
    let challenge: { hello: Hello; nonce: string; expiresAt: number } | undefined;
    let deadline: NodeJS.Timeout | undefined;
    const armDeadline = (milliseconds: number) => {
      if (deadline) clearTimeout(deadline);
      deadline = setTimeout(() => socket.terminate(), milliseconds).unref();
    };

    const admit = async (hello: Hello, lobby: boolean) => {
      const { roomId, deviceId, deviceToken, machineId } = hello;
      if (lobby && sockets.get(deviceId)?.size) {
        throw new StoreError("agent_already_running", "This contributor already has a running connector");
      }
      store.connectDevice(roomId, deviceId, deviceToken, machineId);
      authenticated = { roomId, deviceId, lobby };
      if (lobby) armDeadline(30_000);
      const deviceSockets = sockets.get(deviceId) ?? new Set();
      deviceSockets.add(socket);
      sockets.set(deviceId, deviceSockets);
      await store.markDevice(roomId, deviceId, "online");
      if (socket.readyState !== 1) return;
      socket.send(JSON.stringify({ type: "room.welcome", roomId, deviceId } satisfies ServerMessage));
      for (const task of store.pendingTasks(roomId, deviceId)) {
        socket.send(JSON.stringify(assignedMessage(task)));
      }
      await dispatch(roomId);
    };

    socket.on("message", async (raw) => {
      try {
        const message = deviceMessageSchema.parse(JSON.parse(raw.toString()));
        if (message.type === "device.hello") {
          if (authenticated || challenge) throw new StoreError("already_authenticated", "This socket already started authentication");
          const { room } = store.authenticateDevice(message.roomId, message.deviceId, message.deviceToken);
          if (room.lobby) {
            if (!message.machineId) throw new StoreError("worker_required", "Connect using a local worker and a machine ID");
            const nonce = randomUUID();
            challenge = { hello: message, nonce, expiresAt: Date.now() + 15_000 };
            armDeadline(15_000);
            socket.send(JSON.stringify({ type: "worker.challenge", nonce } satisfies ServerMessage));
          } else {
            await admit(message, false);
          }
          return;
        }
        if (message.type === "worker.readiness") {
          const pending = challenge;
          challenge = undefined;
          if (authenticated || !pending || Date.now() >= pending.expiresAt || message.proof !== workerReadinessProof(pending.nonce)) {
            throw new StoreError("invalid_worker_proof", "The worker did not complete the current readiness challenge");
          }
          await admit(pending.hello, true);
          return;
        }
        if (!authenticated) throw new StoreError("unauthorized_device", "Authenticate before sending device events");
        if (message.type === "device.heartbeat") {
          if (authenticated.lobby) armDeadline(30_000);
          await store.heartbeat(authenticated.roomId, authenticated.deviceId);
        }
        if (message.type === "task.acknowledged") {
          await store.acknowledgeTask(authenticated.roomId, authenticated.deviceId, message);
        }
      } catch (error) {
        const code = error instanceof StoreError ? error.code : "invalid_message";
        const message = error instanceof Error ? error.message : "Invalid device message";
        if (socket.readyState === 1) {
          socket.send(JSON.stringify({ type: "error", code, message } satisfies ServerMessage));
          if (!authenticated && !challenge && deadline) socket.close();
        }
      }
    });

    socket.on("close", async () => {
      if (deadline) clearTimeout(deadline);
      if (!authenticated) return;
      const deviceSockets = sockets.get(authenticated.deviceId);
      deviceSockets?.delete(socket);
      if (deviceSockets?.size === 0) {
        sockets.delete(authenticated.deviceId);
        await store.markDevice(authenticated.roomId, authenticated.deviceId, "offline");
      }
    });
  });

  return app;
}

function bearer(value?: string) {
  if (!value?.startsWith("Bearer ")) throw new StoreError("unauthorized_admin", "Missing room owner token");
  return value.slice("Bearer ".length);
}

function deviceHeader(value: string | string[] | undefined) {
  return typeof value === "string" ? value : undefined;
}

function assignedMessage(task: TaskRecord): ServerMessage {
  return {
    type: "task.assigned", commandId: task.commandId,
    task: {
      id: task.id, title: task.title, description: task.instructions ? `${task.description}\n\nReview feedback: ${task.instructions}` : task.description,
      repository: task.repository, branch: task.branch,
      checkpoint: task.checkpoint, handoffSummary: task.handoffSummary,
      targetDeviceId: task.targetDeviceId, targetSessionId: task.targetSessionId,
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await buildApp();
  await app.listen({
    port: Number(process.env.PORT ?? 8787),
    host: process.env.HOST ?? "127.0.0.1",
  });
}
