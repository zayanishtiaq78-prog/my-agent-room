import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import Fastify, { type FastifyServerOptions } from "fastify";
import websocket from "@fastify/websocket";
import { z } from "zod";
import {
  createRoomRequestSchema, createTaskRequestSchema, deviceMessageSchema, registerDeviceRequestSchema,
  chatRequestSchema, executionRequestSchema, handoffRequestSchema, progressRequestSchema, reviewRequestSchema, roadmapRequestSchema,
  type DeviceMessage, workerReadinessProof, type ServerMessage, roadmapSchema, type Roadmap,
} from "@agent-room/protocol";
import { defaultDisconnectGraceMs, RoomStore, StoreError, type TaskRecord } from "./store.js";

import { templateRoadmap } from "./planner.js";

export async function buildApp(
  filePath = process.env.AGENT_ROOM_DATA ?? "data/state.json",
  options: FastifyServerOptions = { logger: true },
  disconnectGraceMs = defaultDisconnectGraceMs,
) {
  const store = new RoomStore(filePath, disconnectGraceMs);
  await store.load();
  const app = Fastify(options);
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });
  type PlanResult = { roadmap: Roadmap } | { error: string };
  const activePlans = new Map<string, {
    id: string; prompt: string; repository: string; instance?: string; finish(result: PlanResult): void;
  }>();
  app.addHook("preClose", async () => {
    for (const plan of activePlans.values()) plan.finish({ error: "The room server stopped while planning" });
  });
  const setups = new Map<string, { roomId: string; token: string; deviceId: string | undefined; expires: number }>();
  const sockets = new Map<string, Set<{ readyState: number; send(data: string): void }>>();
  const sendTask = (task: TaskRecord) => {
    for (const socket of sockets.get(task.targetDeviceId) ?? []) {
      if (socket.readyState === 1) socket.send(JSON.stringify(assignedMessage(task)));
    }
  };
  const disconnectTimers = new Set<NodeJS.Timeout>();
  app.addHook("onClose", async () => {
    for (const timer of disconnectTimers) clearTimeout(timer);
  });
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

  app.get("/room-http.mjs", async (_request, reply) => reply.type("text/javascript").send(
    await readFile(new URL("../../../packages/protocol/src/http.mjs", import.meta.url), "utf8"),
  ));

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof StoreError) {
      const status = error.code === "room_not_found" ? 404
        : error.code.startsWith("unauthorized") || error.code === "invalid_join_code" ? 401 : 400;
      return reply.code(status)
        .send({ error: error.code, message: error.message });
    }
    if (error && typeof error === "object" && "issues" in error) {
      return reply.code(400).send({ error: "invalid_request", message: Array.isArray(error.issues) && error.issues.some((issue) => issue?.path?.[0] === "repository")
        ? "Enter a credential-free HTTPS GitHub repository URL, such as https://github.com/team/project.git."
        : "Request validation failed" });
    }
    app.log.error(error);
    return reply.code(500).send({ error: "internal_error", message: "Unexpected server error" });
  });

  const installers = [
    { name: "macOS · Apple silicon", file: "Agent-Room-mac-arm64.zip" },
    { name: "macOS · Intel", file: "Agent-Room-mac-x64.zip" },
    { name: "Windows · x64", file: "Agent-Room-win-x64.zip" },
    { name: "Windows · ARM64", file: "Agent-Room-win-arm64.zip" },
  ];
  const downloads = process.env.AGENT_ROOM_DESKTOP_DOWNLOADS;
  const exists = async (file: string) => !!downloads && ((await stat(join(downloads, file)).catch(() => null))?.isFile() ?? false);
  app.get("/api/desktop/installers", async () => {
    const available = await Promise.all(installers.map(async (item) => await exists(item.file) ? item : undefined));
    return { installers: available.flatMap((item) => item ? [{ name: item.name, url: `/desktop/download/${item.file}` }] : []) };
  });
  app.get<{ Params: { file: string } }>("/desktop/download/:file", async ({ params }, reply) => {
    if (!downloads || !installers.some(({ file }) => params.file === file) || !await exists(params.file)) {
      return reply.code(404).send({ message: "This installer is unavailable" });
    }
    return reply.type("application/zip")
      .header("Content-Disposition", `attachment; filename="${params.file}"`)
      .send(createReadStream(join(downloads, params.file)));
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

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/setup", async (request, reply) => {
    const { roomId } = request.params;
    const token = bearer(request.headers.authorization);
    const deviceId = deviceHeader(request.headers["x-agent-device"]);
    if (deviceId) store.authenticateDevice(roomId, deviceId, token);
    else store.authenticateAdmin(roomId, token);
    for (const [key, setup] of setups) {
      if (setup.expires <= Date.now() || (setup.roomId === roomId && setup.deviceId === deviceId)) setups.delete(key);
    }
    const ticket = randomBytes(32).toString("base64url");
    setups.set(ticket, { roomId, token, deviceId, expires: Date.now() + 5 * 60_000 });
    return reply.header("Cache-Control", "no-store").send({ ticket });
  });

  const setupBody = z.object({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
  function readSetup(ticket: string) {
    const setup = setups.get(ticket);
    if (!setup || setup.expires <= Date.now()) {
      setups.delete(ticket);
      throw new StoreError("unauthorized_setup", "Setup expired or was already used. Refresh the launch link in your room.");
    }
    const { roomId, deviceId, token } = setup;
    const room = deviceId ? store.authenticateDevice(roomId, deviceId, token).room : store.authenticateAdmin(roomId, token);
    return { roomId, deviceId, token, repository: room.repository };
  }

  app.post("/api/setup/inspect", async (request, reply) => {
    const { ticket } = setupBody.parse(request.body);
    const { deviceId, repository } = readSetup(ticket);
    return reply.header("Cache-Control", "no-store").send({ contributor: Boolean(deviceId), repository });
  });

  app.post("/api/setup/redeem", async (request, reply) => {
    const { ticket } = setupBody.parse(request.body);
    const { roomId, deviceId, token, repository } = readSetup(ticket);
    setups.delete(ticket);
    return reply.header("Cache-Control", "no-store").send({ roomId, deviceId, token, repository });
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/main-agent", async (request) => {
    const { instance, machineId, action } = z.object({
      instance: z.uuid(), machineId: z.uuid(), action: z.enum(["ready", "stop"]),
    }).parse(request.body);
    store.mainAgent(request.params.roomId, bearer(request.headers.authorization), instance, machineId, action);
    if (action === "ready") await dispatch(request.params.roomId);
    return { ok: true };
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/start", async (request) => {
    const token = bearer(request.headers.authorization);
    await store.startCall(request.params.roomId, token);
    return { ok: true };
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/roadmap", async (request) => {
    const token = bearer(request.headers.authorization);
    const room = store.authenticateAdmin(request.params.roomId, token);
    const { prompt } = roadmapRequestSchema.parse(request.body);
    if (!room.lobby) return store.saveRoadmap(room.id, token, prompt, templateRoadmap(prompt));
    if (!room.callStartedAt) throw new StoreError("call_not_started", "Start the call from the lobby first");
    store.requireMainAgent(room.id);
    const repository = room.repository;
    if (!repository) throw new StoreError("repository_required", "The room has no shared repository");
    if (activePlans.has(room.id)) throw new StoreError("planning_in_progress", "The main agent is already drafting this roadmap");
    let timeout: NodeJS.Timeout | undefined;
    const result = new Promise<PlanResult>((finish) => {
      timeout = setTimeout(() => finish({ error: "The main agent did not finish the roadmap in time. Check the host connector and try again." }), 125_000);
      activePlans.set(room.id, { id: randomUUID(), prompt, repository, finish });
    });
    try {
      const outcome = await result;
      if ("error" in outcome) throw new StoreError("codex_planning_failed", outcome.error);
      return await store.saveRoadmap(room.id, token, prompt, outcome.roadmap);
    } finally {
      clearTimeout(timeout);
      activePlans.delete(room.id);
    }
  });

  app.post<{ Params: { roomId: string } }>("/api/rooms/:roomId/main-agent/roadmap", async (request) => {
    const room = store.authenticateAdmin(request.params.roomId, bearer(request.headers.authorization));
    const input = z.discriminatedUnion("action", [
      z.object({ action: z.literal("claim"), instance: z.uuid() }),
      z.object({ action: z.literal("complete"), instance: z.uuid(), id: z.uuid(),
        result: z.union([z.object({ roadmap: roadmapSchema }), z.object({ error: z.string().trim().min(1).max(1000) })]) }),
    ]).parse(request.body);
    store.requireMainAgent(room.id, input.instance);
    const job = activePlans.get(room.id);
    if (input.action === "claim") {
      if (!job) return { job: null };
      job.instance = input.instance;
      return { job: { id: job.id, prompt: job.prompt, repository: job.repository } };
    }
    if (!job || job.id !== input.id || job.instance !== input.instance) {
      throw new StoreError("stale_plan", "This roadmap request is no longer active");
    }
    job.finish(input.result);
    return { ok: true };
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
    await dispatch(request.params.roomId);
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

  app.get<{ Params: { roomId: string; taskId: string } }>("/api/rooms/:roomId/tasks/:taskId/control", async (request) => {
    const deviceId = deviceHeader(request.headers["x-agent-device"]);
    if (!deviceId) throw new StoreError("unauthorized_device", "Missing device ID");
    return store.taskControl(request.params.roomId, deviceId, bearer(request.headers.authorization), request.params.taskId);
  });

  app.post<{ Params: { roomId: string; taskId: string } }>("/api/rooms/:roomId/tasks/:taskId/cancel", async (request) => {
    const { roomId, taskId } = request.params;
    await store.cancelTask(roomId, bearer(request.headers.authorization), taskId);
    await dispatch(roomId);
    return { ok: true };
  });

  app.post<{ Params: { roomId: string; taskId: string } }>("/api/rooms/:roomId/tasks/:taskId/merge", async (request) => {
    const { roomId, taskId } = request.params;
    const input = z.discriminatedUnion("action", [
      z.object({ action: z.literal("authorize"), commit: z.string().regex(/^[a-f0-9]{40}$/) }),
      z.object({ action: z.literal("complete"), commit: z.string().regex(/^[a-f0-9]{40}$/), instance: z.uuid() }),
      z.object({ action: z.literal("fail"), commit: z.string().regex(/^[a-f0-9]{40}$/), instance: z.uuid(), feedback: z.string().trim().min(1).max(1000) }),
    ]).parse(request.body);
    const token = bearer(request.headers.authorization);
    if (input.action === "authorize") await store.authorizeMerge(roomId, token, taskId, input.commit);
    else if (input.action === "complete") await store.finishMerge(roomId, token, taskId, input.commit, input.instance);
    else await store.mergeFailed(roomId, token, taskId, input.commit, input.instance, input.feedback);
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
      store.connectDevice(roomId, deviceId, deviceToken, machineId, hello.slots);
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
            challenge = { hello: message, nonce, expiresAt: Date.now() + 25_000 };
            armDeadline(25_000);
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
          store.heartbeat(authenticated.roomId, authenticated.deviceId);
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
        const { roomId, deviceId, lobby } = authenticated;
        try {
          await store.markDevice(roomId, deviceId, "offline");
          if (lobby) {
            const timer = setTimeout(() => {
              disconnectTimers.delete(timer);
              void dispatch(roomId).catch((error) => app.log.error(error));
            }, disconnectGraceMs).unref();
            disconnectTimers.add(timer);
          }
        } catch (error) {
          app.log.error(error);
        }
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
      checkpoint: task.checkpoint, dependencies: task.dependencies, handoffSummary: task.handoffSummary,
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
