import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { localMachineId, type AgentSession, type Roadmap } from "@agent-room/protocol";

type DeviceRecord = {
  id: string;
  name: string;
  ownerName: string;
  tokenHash: string;
  sessions: AgentSession[];
  status: "online" | "offline";
  lastSeenAt: string;
  machineId?: string;
  workerReady?: boolean;
  joinedCall?: boolean;
  exhaustedSessions?: string[];
};

export type TaskRecord = {
  id: string;
  commandId: string;
  title: string;
  description: string;
  targetDeviceId: string;
  targetSessionId: string;
  status: "assigned" | "acknowledged" | "coding" | "testing" | "blocked" | "review" | "approved" | "waiting_for_agent";
  repository?: string | undefined;
  branch?: string;
  roadmapIndex?: number;
  instructions?: string;
  checkpoint?: { branch: string; commit: string };
  handoffs?: Array<{ deviceId: string; commandId: string }>;
  handoffSummary?: string;
  handoffCapability?: string;
  file?: string | undefined;
  commit?: string | undefined;
  createdAt: string;
  acknowledgedAt?: string | undefined;
};

type RoomRecord = {
  id: string;
  goal: string;
  ownerName: string;
  joinCode: string;
  adminTokenHash: string;
  createdAt: string;
  repository?: string | undefined;
  roadmap?: Roadmap;
  lobby?: boolean;
  hostMachineId?: string;
  callStartedAt?: string;
  execution?: "draft" | "running" | "paused";
  messages?: Array<{ id: string; author: string; text: string; at: string }>;
  devices: DeviceRecord[];
  tasks: TaskRecord[];
  events: Array<{ id: string; type: string; at: string; data: Record<string, unknown> }>;
};

type State = { rooms: RoomRecord[] };

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const now = () => new Date().toISOString();

export class RoomStore {
  private state: State = { rooms: [] };
  private persistence = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async load() {
    try {
      this.state = JSON.parse(await readFile(this.filePath, "utf8")) as State;
      for (const room of this.state.rooms) {
        for (const device of room.devices) {
          device.status = "offline";
          device.workerReady = false;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  async createRoom(goal: string, ownerName: string, repository?: string | undefined, lobby = false) {
    if (lobby && !repository) throw new StoreError("repository_required", "Add the shared repository URL");
    const hostMachineId = lobby ? await localMachineId() : undefined;
    const adminToken = secret();
    const room: RoomRecord = {
      id: randomUUID(), goal, ownerName, joinCode: secret(), repository, lobby, adminTokenHash: hash(adminToken),
      createdAt: now(), devices: [], tasks: [], events: [],
    };
    if (hostMachineId) room.hostMachineId = hostMachineId;
    this.addEvent(room, "room.created", { ownerName, goal });
    this.state.rooms.push(room);
    await this.persist();
    return { roomId: room.id, joinCode: room.joinCode, adminToken };
  }

  async registerDevice(roomId: string, input: { name: string; ownerName: string; joinCode: string; sessions: AgentSession[] }) {
    const room = this.requireRoom(roomId);
    if (room.joinCode !== (room.joinCode.length === 6 ? input.joinCode.toUpperCase() : input.joinCode)) throw new StoreError("invalid_join_code", "Invalid room code");
    if (room.lobby && input.sessions.length !== 1) throw new StoreError("one_agent_per_device", "Register exactly one local agent");
    const deviceToken = secret();
    const device: DeviceRecord = {
      id: randomUUID(), name: input.name, ownerName: input.ownerName, tokenHash: hash(deviceToken),
      sessions: input.sessions, status: "offline", lastSeenAt: now(),
    };
    room.devices.push(device);
    this.addEvent(room, "device.registered", { deviceId: device.id, name: device.name, ownerName: device.ownerName });
    await this.persist();
    return { deviceId: device.id, deviceToken };
  }

  authenticateDevice(roomId: string, deviceId: string, token: string) {
    const room = this.requireRoom(roomId);
    const device = room.devices.find((candidate) => candidate.id === deviceId);
    if (!device || device.tokenHash !== hash(token)) throw new StoreError("unauthorized_device", "Invalid device credentials");
    return { room, device };
  }

  authenticateAdmin(roomId: string, token: string) {
    const room = this.requireRoom(roomId);
    if (room.adminTokenHash !== hash(token)) throw new StoreError("unauthorized_admin", "Invalid room owner credentials");
    return room;
  }

  connectDevice(roomId: string, deviceId: string, token: string, machineId?: string) {
    const { room, device } = this.authenticateDevice(roomId, deviceId, token);
    if (!room.lobby) return;
    if (!machineId) {
      throw new StoreError("worker_required", "Start a local worker with access to the shared repository");
    }
    if (room.hostMachineId === machineId) {
      throw new StoreError("host_machine", "The host computer already runs the orchestrator");
    }
    if ((device.machineId && device.machineId !== machineId)
      || room.devices.some((other) => other.id !== device.id && other.machineId === machineId)) {
      throw new StoreError("machine_registered", "This computer already has a local agent in this room");
    }
    device.machineId = machineId;
    device.workerReady = true;
  }

  async startCall(roomId: string, token: string) {
    const room = this.authenticateAdmin(roomId, token);
    if (!room.lobby || room.callStartedAt) return;
    if (!room.devices.length || !room.devices.every((device) => this.isReady(device))) {
      throw new StoreError("agents_not_ready", "Wait for every joined contributor to connect their local agent");
    }
    room.callStartedAt = now();
    for (const device of room.devices) device.joinedCall = true;
    await this.persist();
  }

  async removeWaitingDevice(roomId: string, token: string, deviceId: string) {
    const room = this.authenticateAdmin(roomId, token);
    const device = room.devices.find((candidate) => candidate.id === deviceId);
    if (!room.lobby || room.callStartedAt || !device || device.status === "online") {
      throw new StoreError("device_not_removable", "Only disconnected contributors can be removed before the call starts");
    }
    room.devices = room.devices.filter((candidate) => candidate.id !== deviceId);
    await this.persist();
  }

  private isReady(device: DeviceRecord) {
    return device.status === "online" && device.workerReady === true;
  }

  private requireCall(room: RoomRecord) {
    if (room.lobby && !room.callStartedAt) throw new StoreError("call_not_started", "Start the call from the lobby first");
  }

  async markDevice(roomId: string, deviceId: string, status: "online" | "offline") {
    const room = this.requireRoom(roomId);
    const device = room.devices.find((candidate) => candidate.id === deviceId);
    if (!device) return;
    device.status = status;
    if (status === "offline") device.workerReady = false;
    if (room.callStartedAt && this.isReady(device)) device.joinedCall = true;
    device.lastSeenAt = now();
    this.addEvent(room, status === "online" ? "device.connected" : "device.disconnected", { deviceId });
    await this.persist();
  }

  async heartbeat(roomId: string, deviceId: string) {
    const room = this.requireRoom(roomId);
    const device = room.devices.find((candidate) => candidate.id === deviceId);
    if (!device) return;
    device.lastSeenAt = now();
    if (device.status !== "online") device.status = "online";
    await this.persist();
  }

  async createTask(roomId: string, token: string, input: {
    title: string;
    description: string;
    targetDeviceId: string;
    targetSessionId: string;
  }) {
    const room = this.authenticateAdmin(roomId, token);
    this.requireCall(room);
    const targetDevice = room.devices.find((device) => device.id === input.targetDeviceId);
    const targetSession = targetDevice?.sessions.find((session) => session.id === input.targetSessionId);
    if (!targetDevice || !targetSession) {
      throw new StoreError("unknown_session", "The target device and session pair is not registered in this room");
    }
    if (targetDevice.exhaustedSessions?.includes(targetSession.id)) {
      throw new StoreError("session_exhausted", "This agent reported token exhaustion");
    }
    const task: TaskRecord = {
      id: randomUUID(), commandId: randomUUID(), title: input.title, description: input.description,
      repository: room.repository, branch: this.branch(targetDevice, targetSession.id),
      targetDeviceId: targetDevice.id, targetSessionId: targetSession.id, status: "assigned", createdAt: now(),
    };
    room.tasks.push(task);
    this.addEvent(room, "task.assigned", {
      taskId: task.id, commandId: task.commandId,
      targetDeviceId: task.targetDeviceId, targetSessionId: task.targetSessionId,
    });
    await this.persist();
    return { task, deviceId: targetDevice.id };
  }

  async acknowledgeTask(roomId: string, deviceId: string, acknowledgement: {
    commandId: string;
    taskId: string;
    sessionId: string;
  }) {
    const room = this.requireRoom(roomId);
    const task = room.tasks.find((candidate) => candidate.commandId === acknowledgement.commandId);
    if (!task || task.targetDeviceId !== deviceId || task.id !== acknowledgement.taskId
      || task.targetSessionId !== acknowledgement.sessionId) {
      throw new StoreError(
        "unauthorized_acknowledgement",
        "The acknowledgement does not match a task assigned to this device and session",
      );
    }
    if (task.status !== "assigned") return;
    task.status = "acknowledged";
    task.acknowledgedAt = now();
    this.addEvent(room, "task.acknowledged", { taskId: task.id, commandId: task.commandId, deviceId });
    await this.persist();
  }

  pendingTasks(roomId: string, deviceId: string) {
    const room = this.requireRoom(roomId);
    return room.tasks.filter((task) => task.targetDeviceId === deviceId && task.status === "assigned");
  }

  snapshot(roomId: string, token: string, deviceId?: string) {
    const room = deviceId
      ? this.authenticateDevice(roomId, deviceId, token).room
      : this.authenticateAdmin(roomId, token);
    return {
      id: room.id, goal: room.goal, ownerName: room.ownerName, createdAt: room.createdAt,
      devices: room.devices.map(({ tokenHash: _tokenHash, machineId: _machineId, ...device }) => device),
      lobby: room.lobby, callStartedAt: room.callStartedAt,
      tasks: room.tasks, events: room.events, repository: room.repository,
      roadmap: room.roadmap, execution: room.execution, messages: room.messages ?? [],
    };
  }

  async saveRoadmap(roomId: string, token: string, prompt: string, roadmap: Roadmap) {
    const room = this.authenticateAdmin(roomId, token);
    this.requireCall(room);
    if (room.tasks.some((task) => task.roadmapIndex !== undefined) || room.execution === "running") {
      throw new StoreError("roadmap_started", "This roadmap has started. Create a new room to plan another project.");
    }
    room.goal = prompt;
    room.roadmap = roadmap;
    room.execution = "draft";
    await this.persist();
    return roadmap;
  }

  async setExecution(roomId: string, token: string, action: "approve" | "pause") {
    const room = this.authenticateAdmin(roomId, token);
    this.requireCall(room);
    if (!room.roadmap) throw new StoreError("missing_roadmap", "Draft a roadmap first");
    room.execution = action === "approve" ? "running" : "paused";
    this.addEvent(room, `execution.${room.execution}`, {});
    await this.persist();
  }

  async dispatch(roomId: string) {
    const room = this.requireRoom(roomId);
    if (room.execution === "paused" || (room.lobby && !room.callStartedAt)) return [];
    const busy = new Set(room.tasks.filter((task) =>
      task.status !== "approved" && task.status !== "waiting_for_agent").map((task) => task.targetDeviceId));
    const available = room.devices.filter((device) => device.status === "online" && (!room.lobby || this.isReady(device)) && !busy.has(device.id));
    const dispatched: TaskRecord[] = [];
    const claim = (capability: string, excluded: string[] = []) => {
      for (const [index, device] of available.entries()) {
        if (excluded.includes(device.id)) continue;
        const session = device.sessions.find((candidate) => !device.exhaustedSessions?.includes(candidate.id)
          && (capability === "general" || candidate.capabilities.some((item) =>
            item.toLowerCase() === capability || item.toLowerCase() === "general")));
        if (!session) continue;
        available.splice(index, 1);
        return { device, session };
      }
    };

    for (const task of room.tasks) {
      if (task.status !== "waiting_for_agent") continue;
      const match = claim(task.handoffCapability ?? "general", task.handoffs?.map((handoff) => handoff.deviceId));
      if (!match) continue;
      const { device, session } = match;
      task.targetDeviceId = device.id;
      task.targetSessionId = session.id;
      task.branch = this.branch(device, session.id);
      task.commandId = randomUUID();
      task.acknowledgedAt = undefined;
      task.file = undefined;
      task.status = "assigned";
      dispatched.push(task);
      this.addEvent(room, "task.reassigned", { taskId: task.id, targetDeviceId: device.id, commandId: task.commandId });
      this.addMessage(room, "Orchestrator", `${session.name} on ${device.name} is taking over ${task.title}.`);
    }

    const backlog = room.execution === "running" ? room.roadmap?.tasks ?? [] : [];
    const started = new Set(room.tasks.map((task) => task.roadmapIndex));
    for (const [index, item] of backlog.entries()) {
      if (started.has(index)) continue;
      const match = claim(item.capability.toLowerCase());
      if (!match) continue;
      const { device, session } = match;
      const task: TaskRecord = {
        id: randomUUID(), commandId: randomUUID(), title: item.title, description: item.description,
        targetDeviceId: device.id, targetSessionId: session.id, status: "assigned", roadmapIndex: index,
        createdAt: now(), repository: room.repository, branch: this.branch(device, session.id),
      };
      room.tasks.push(task);
      dispatched.push(task);
      this.addEvent(room, "task.assigned", { taskId: task.id, targetDeviceId: device.id });
      this.addMessage(room, "Orchestrator", `Assigned ${task.title} to ${session.name}.`);
    }
    if (dispatched.length) await this.persist();
    return dispatched;
  }

  async chat(roomId: string, token: string, text: string, deviceId?: string) {
    const { room, author } = this.speaker(roomId, token, deviceId);
    this.requireCall(room);
    if (room.lobby && deviceId && !room.devices.some((device) => device.id === deviceId && device.joinedCall && this.isReady(device))) {
      throw new StoreError("connector_reconnecting", "Your local agent is reconnecting. The call is read-only until it returns.");
    }
    this.addMessage(room, author, text);
    await this.persist();
  }

  async handoff(roomId: string, deviceId: string, token: string, taskId: string, input: {
    commandId: string; summary: string; commit?: string | undefined;
  }) {
    const { room, device } = this.authenticateDevice(roomId, deviceId, token);
    const task = room.tasks.find((candidate) => candidate.id === taskId);
    if (task?.handoffs?.some((attempt) => attempt.deviceId === deviceId && attempt.commandId === input.commandId)) return;
    if (!task || task.targetDeviceId !== deviceId || task.commandId !== input.commandId
      || !["assigned", "acknowledged", "coding", "testing", "blocked"].includes(task.status)) {
      throw new StoreError("stale_handoff", "Only the current worker can hand off an unfinished assignment");
    }
    if (input.commit && (!task.branch || !task.repository)) {
      throw new StoreError("invalid_checkpoint", "The current assignment has no Git branch to checkpoint");
    }

    const session = device.sessions.find((candidate) => candidate.id === task.targetSessionId);
    (device.exhaustedSessions ??= []).push(task.targetSessionId);
    (task.handoffs ??= []).push({ deviceId, commandId: input.commandId });
    task.handoffCapability ??= (room.roadmap?.tasks[task.roadmapIndex ?? -1]?.capability
      ?? session?.capabilities.find((capability) => capability.toLowerCase() !== "general") ?? "general").toLowerCase();
    if (input.commit && task.branch) task.checkpoint = { branch: task.branch, commit: input.commit };
    task.handoffSummary = input.summary;
    task.status = "waiting_for_agent";
    this.addEvent(room, "task.token_exhausted", { taskId, deviceId, commandId: input.commandId });
    this.addMessage(room, "Orchestrator", `${session?.name ?? device.name} ran out of tokens on ${task.title}. ${input.summary}`);
    await this.persist();
  }

  async progress(roomId: string, deviceId: string, token: string, taskId: string, input: {
    status: "coding" | "testing" | "blocked" | "review";
    summary: string; file?: string | undefined; commit?: string | undefined; commandId?: string | undefined;
  }) {
    const { room, author } = this.speaker(roomId, token, deviceId);
    const task = room.tasks.find((candidate) => candidate.id === taskId && candidate.targetDeviceId === deviceId);
    if (!task) throw new StoreError("unauthorized_task", "This device does not own the task");
    if (input.commandId && task.commandId !== input.commandId) throw new StoreError("stale_progress", "Assignment has changed");
    if (task.status === "waiting_for_agent" || task.status === "approved" || task.status === "review") {
      if (task.commit && task.commit === input.commit) return;
      throw new StoreError("review_pending", "This submission is already under review or approved");
    }
    task.status = input.status;
    task.commit = input.commit;
    task.file = input.file;
    this.addMessage(room, author, `${task.title} · ${input.summary}${input.commit ? ` · ${input.commit.slice(0, 12)}` : ""}`);
    await this.persist();
  }

  async review(roomId: string, token: string, taskId: string, input: {
    decision: "approve" | "revise"; feedback: string; commit: string;
  }) {
    const room = this.authenticateAdmin(roomId, token);
    const task = room.tasks.find((candidate) => candidate.id === taskId);
    if (!task || task.status !== "review" || task.commit !== input.commit) {
      throw new StoreError("stale_review", "Review the current submitted commit");
    }
    this.addMessage(room, "Orchestrator", `${task.title} · ${input.feedback}`);
    if (input.decision === "approve") {
      task.status = "approved";
    } else {
      task.status = "assigned";
      task.commandId = randomUUID();
      task.acknowledgedAt = undefined;
      task.commit = undefined;
      task.instructions = input.feedback;
    }
    await this.persist();
    return task;
  }

  private speaker(roomId: string, token: string, deviceId?: string) {
    if (!deviceId) {
      const room = this.authenticateAdmin(roomId, token);
      return { room, author: room.ownerName };
    }
    const { room, device } = this.authenticateDevice(roomId, deviceId, token);
    return { room, author: `${device.ownerName} · ${device.name}` };
  }

  private addMessage(room: RoomRecord, author: string, text: string) {
    const messages = room.messages ??= [];
    messages.push({ id: randomUUID(), author, text, at: now() });
    if (messages.length > 200) messages.shift();
  }

  private branch(device: DeviceRecord, sessionId: string) {
    return `agent-room/${device.id}/${hash(sessionId).slice(0, 12)}`;
  }

  private requireRoom(roomId: string) {
    const room = this.state.rooms.find((candidate) => candidate.id === roomId);
    if (!room) throw new StoreError("room_not_found", "Room not found");
    return room;
  }

  private addEvent(room: RoomRecord, type: string, data: Record<string, unknown>) {
    room.events.push({ id: randomUUID(), type, at: now(), data });
  }

  private async persist() {
    const write = this.persistence.then(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      await writeFile(temporaryPath, JSON.stringify(this.state, null, 2));
      await rename(temporaryPath, this.filePath);
    });
    this.persistence = write.catch(() => undefined);
    await write;
  }
}

export class StoreError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
