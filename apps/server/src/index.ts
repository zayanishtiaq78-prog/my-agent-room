import { pathToFileURL } from "node:url";
import Fastify, { type FastifyServerOptions } from "fastify";
import websocket from "@fastify/websocket";
import {
  createRoomRequestSchema, createTaskRequestSchema, deviceMessageSchema, registerDeviceRequestSchema,
  type ServerMessage,
} from "@agent-room/protocol";
import { RoomStore, StoreError } from "./store.js";

export async function buildApp(
  filePath = process.env.AGENT_ROOM_DATA ?? "data/state.json",
  options: FastifyServerOptions = { logger: true },
) {
  const store = new RoomStore(filePath);
  await store.load();
  const app = Fastify(options);
  await app.register(websocket);
  const sockets = new Map<string, Set<{ send(data: string): void }>>();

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
    return reply.code(201).send(await store.createRoom(input.goal, input.ownerName));
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/devices", async (request, reply) => {
    const input = registerDeviceRequestSchema.parse(request.body);
    return reply.code(201).send(await store.registerDevice(request.params.roomId, input));
  });

  app.get<{ Params: { roomId: string } }>("/api/rooms/:roomId", async (request) => {
    return store.snapshot(request.params.roomId, bearer(request.headers.authorization));
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/tasks", async (request, reply) => {
    const input = createTaskRequestSchema.parse(request.body);
    const { task, deviceId } = await store.createTask(request.params.roomId, bearer(request.headers.authorization), input);
    const message = assignedMessage(task);
    for (const socket of sockets.get(deviceId) ?? []) socket.send(JSON.stringify(message));
    return reply.code(201).send(task);
  });

  app.get("/ws", { websocket: true }, (socket) => {
    let authenticated: { roomId: string; deviceId: string } | undefined;

    socket.on("message", async (raw) => {
      try {
        const message = deviceMessageSchema.parse(JSON.parse(raw.toString()));
        if (message.type === "device.hello") {
          store.authenticateDevice(message.roomId, message.deviceId, message.deviceToken);
          authenticated = { roomId: message.roomId, deviceId: message.deviceId };
          const deviceSockets = sockets.get(message.deviceId) ?? new Set();
          deviceSockets.add(socket);
          sockets.set(message.deviceId, deviceSockets);
          await store.markDevice(message.roomId, message.deviceId, "online");
          socket.send(JSON.stringify({
            type: "room.welcome", roomId: message.roomId, deviceId: message.deviceId,
          } satisfies ServerMessage));
          for (const task of store.pendingTasks(message.roomId, message.deviceId)) {
            socket.send(JSON.stringify(assignedMessage(task)));
          }
          return;
        }
        if (!authenticated) throw new StoreError("unauthorized_device", "Authenticate before sending device events");
        if (message.type === "device.heartbeat") await store.heartbeat(authenticated.roomId, authenticated.deviceId);
        if (message.type === "task.acknowledged") {
          await store.acknowledgeTask(authenticated.roomId, authenticated.deviceId, message);
        }
      } catch (error) {
        const code = error instanceof StoreError ? error.code : "invalid_message";
        const message = error instanceof Error ? error.message : "Invalid device message";
        socket.send(JSON.stringify({ type: "error", code, message } satisfies ServerMessage));
      }
    });

    socket.on("close", async () => {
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

function assignedMessage(task: {
  id: string;
  commandId: string;
  title: string;
  description: string;
  targetDeviceId: string;
  targetSessionId: string;
}): ServerMessage {
  return {
    type: "task.assigned", commandId: task.commandId,
    task: {
      id: task.id, title: task.title, description: task.description,
      targetDeviceId: task.targetDeviceId, targetSessionId: task.targetSessionId,
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await buildApp();
  await app.listen({
    port: Number(process.env.PORT ?? 8787),
    host: process.env.HOST ?? "0.0.0.0",
  });
}
