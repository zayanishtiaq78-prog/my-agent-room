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
  slots?: number;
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
  status: "assigned" | "acknowledged" | "coding" | "testing" | "blocked" | "review" | "approved" | "waiting_for_agent" | "cancelled";
  repository?: string | undefined;
  branch?: string;
  roadmapIndex?: number;
  instructions?: string;
  checkpoint?: { branch: string; commit: string };
  dependencies?: Array<{ branch: string; commit: string }>;
  mergeAuthorized?: string | undefined;
  mergedAt?: string;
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

export const defaultDisconnectGraceMs = 30_000;

export class RoomStore {
  private state: State = { rooms: [] };
  private persistence = Promise.resolve();
  private readonly mainAgents = new Map<string, { instance: string; machineId: string; expires: number }>();

  constructor(private readonly filePath: string, private readonly disconnectGraceMs = defaultDisconnectGraceMs) {}

  async load() {
    try {
      this.state = JSON.parse(await readFile(this.filePath, "utf8")) as State;
      for (const room of this.state.rooms) {
        for (const device of room.devices) {
          if (device.status === "online") device.lastSeenAt = now();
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

  connectDevice(roomId: string, deviceId: string, token: string, machineId?: string, slots = 1) {
    const { room, device } = this.authenticateDevice(roomId, deviceId, token);
    if (!room.lobby) return;
    if (!machineId) {
      throw new StoreError("worker_required", "Start a local worker with access to the shared repository");
    }
    if ((this.activeMain(roomId)?.machineId ?? room.hostMachineId) === machineId) {
      throw new StoreError("host_machine", "The host computer already runs the orchestrator");
    }
    if (device.machineId && device.machineId !== machineId) {
      throw new StoreError("machine_registered", "This agent belongs to another local connector installation");
    }
    device.machineId = machineId;
    device.slots = slots;
    device.workerReady = true;
  }

  private activeMain(roomId: string) {
    const entry = this.mainAgents.get(roomId);
    return entry && entry.expires > Date.now() ? entry : undefined;
  }

  mainAgent(roomId: string, token: string, instance: string, machineId: string, action: "ready" | "stop") {
    this.authenticateAdmin(roomId, token);
    const active = this.activeMain(roomId);
    if (action === "stop") {
      if (active?.instance === instance && active.machineId === machineId) this.mainAgents.delete(roomId);
      return;
    }
    if (active && (active.instance !== instance || active.machineId !== machineId)) throw new StoreError("main_agent_running", "This room already has an active main agent");
    this.mainAgents.set(roomId, { instance, machineId, expires: Date.now() + 25_000 });
  }

  requireMainAgent(roomId: string, instance?: string) {
    const active = this.activeMain(roomId);
    if (instance && active?.instance !== instance) throw new StoreError("unauthorized_main_agent", "The main agent lease is no longer active");
    if (!active) throw new StoreError("main_agent_not_ready", "Start the host’s main agent first");
  }

  async startCall(roomId: string, token: string) {
    const room = this.authenticateAdmin(roomId, token);
    if (!room.lobby || room.callStartedAt) return;
    if (!room.devices.length || !room.devices.every((device) => this.isReady(device))) {
      throw new StoreError("agents_not_ready", "Wait for every joined contributor to connect their local agent");
    }
    this.requireMainAgent(room.id);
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

  heartbeat(roomId: string, deviceId: string) {
    const room = this.requireRoom(roomId);
    const device = room.devices.find((candidate) => candidate.id === deviceId);
    if (device?.status === "online") device.lastSeenAt = now();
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
    const taskId = randomUUID();
    const task: TaskRecord = {
      id: taskId, commandId: randomUUID(), title: input.title, description: input.description,
      repository: room.repository, branch: this.branch(targetDevice, targetSession.id, taskId),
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
      lobby: room.lobby, callStartedAt: room.callStartedAt, mainAgentReady: Boolean(this.activeMain(room.id)),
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
    this.addMessage(room, "Orchestrator", `Drafted a roadmap with ${roadmap.tasks.length} tasks for the host to approve.`);
    await this.persist();
    return roadmap;
  }

  async setExecution(roomId: string, token: string, action: "approve" | "pause") {
    const room = this.authenticateAdmin(roomId, token);
    this.requireCall(room);
    if (!room.roadmap) throw new StoreError("missing_roadmap", "Draft a roadmap first");
    room.execution = action === "approve" ? "running" : "paused";
    this.addEvent(room, `execution.${room.execution}`, {});
    this.addMessage(room, "Orchestrator", action === "approve" ? "Host approved dispatch." : "Host paused new dispatch.");
    await this.persist();
  }

  async dispatch(roomId: string) {
    const room = this.requireRoom(roomId);
    if (room.execution === "paused" || (room.lobby && (!room.callStartedAt || !this.activeMain(room.id)))) return [];
    const busy = new Map<string, Set<string>>();
    const machineWork = new Map<string, number>();
    const machineLimits = new Map<string, number>();
    const devices = new Map(room.devices.map((device) => [device.id, device]));
    for (const device of room.devices) {
      if (device.status !== "online" || !device.machineId) continue;
      const current = machineLimits.get(device.machineId) ?? Infinity;
      machineLimits.set(device.machineId, Math.min(current, device.slots ?? 1));
    }
    for (const task of room.tasks) {
      if (["approved", "waiting_for_agent", "cancelled"].includes(task.status)) continue;
      const sessions = busy.get(task.targetDeviceId) ?? new Set<string>();
      sessions.add(task.targetSessionId);
      busy.set(task.targetDeviceId, sessions);
      const machine = devices.get(task.targetDeviceId)?.machineId;
      if (machine) machineWork.set(machine, (machineWork.get(machine) ?? 0) + 1);
    }
    const available = room.devices.filter((device) => device.status === "online" && (!room.lobby || this.isReady(device)));
    const dispatched: TaskRecord[] = [];
    const claim = (capability: string, excluded: string[] = []) => {
      for (const device of available) {
        if (excluded.includes(device.id)) continue;
        const machine = device.machineId;
        if (machine && (machineWork.get(machine) ?? 0) >= (machineLimits.get(machine) ?? 1)) continue;
        const activeSessions = busy.get(device.id) ?? new Set<string>();
        const session = device.sessions.find((candidate) => !activeSessions.has(candidate.id) && !device.exhaustedSessions?.includes(candidate.id)
          && (capability === "general" || candidate.capabilities.some((item) =>
            item.toLowerCase() === capability || item.toLowerCase() === "general")));
        if (!session) continue;
        activeSessions.add(session.id);
        busy.set(device.id, activeSessions);
        if (machine) machineWork.set(machine, (machineWork.get(machine) ?? 0) + 1);
        return { device, session };
      }
    };

    for (const task of room.tasks) {
      const previous = room.devices.find((device) => device.id === task.targetDeviceId);
      const disconnected = room.lobby && previous?.status === "offline"
        && Date.now() - Date.parse(previous.lastSeenAt) >= this.disconnectGraceMs
        && ["assigned", "acknowledged", "coding", "testing", "blocked"].includes(task.status);
      if (task.status !== "waiting_for_agent" && !disconnected) continue;
      const originalSession = previous?.sessions.find((session) => session.id === task.targetSessionId);
      const capability = task.handoffCapability ?? room.roadmap?.tasks[task.roadmapIndex ?? -1]?.capability
        ?? originalSession?.capabilities.find((item) => item.toLowerCase() !== "general") ?? "general";
      const excluded = [task.targetDeviceId, ...(task.handoffs?.map((handoff) => handoff.deviceId) ?? [])];
      const match = claim(capability.toLowerCase(), excluded);
      if (!match) continue;
      const { device, session } = match;
      task.targetDeviceId = device.id;
      task.targetSessionId = session.id;
      task.branch = this.branch(device, session.id, task.id);
      task.commandId = randomUUID();
      task.acknowledgedAt = undefined;
      task.file = undefined;
      if (disconnected) task.handoffSummary = "The previous connector disconnected. Continue from the available checkpoint or default branch.";
      task.status = "assigned";
      dispatched.push(task);
      this.addEvent(room, "task.reassigned", { taskId: task.id, targetDeviceId: device.id, commandId: task.commandId });
      this.addMessage(room, "Orchestrator", `${session.name} on ${device.name} is taking over ${task.title}.`);
    }

    const backlog = room.execution === "running" ? room.roadmap?.tasks ?? [] : [];
    const started = new Map(room.tasks.map((task) => [task.roadmapIndex, task]));
    for (const [index, item] of backlog.entries()) {
      if (started.has(index)) continue;
      const prerequisites = (item.dependsOn ?? []).map((dependency) => started.get(dependency));
      if (prerequisites.some((dependency) => dependency?.status !== "approved" || !dependency.commit || !dependency.branch)) continue;
      const dependencies = prerequisites.flatMap((task) => task?.branch && task.commit ? [{ branch: task.branch, commit: task.commit }] : []);
      const match = claim(item.capability.toLowerCase());
      if (!match) continue;
      const { device, session } = match;
      const taskId = randomUUID();
      const task: TaskRecord = {
        id: taskId, commandId: randomUUID(), title: item.title, description: item.description,
        targetDeviceId: device.id, targetSessionId: session.id, status: "assigned", roadmapIndex: index, dependencies,
        createdAt: now(), repository: room.repository, branch: this.branch(device, session.id, taskId),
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
    if ((room.lobby || input.commandId) && task.commandId !== input.commandId) throw new StoreError("stale_progress", "Assignment has changed");
    if (task.status === "waiting_for_agent" || task.status === "approved" || task.status === "review" || task.status === "cancelled") {
      if (task.commit && task.commit === input.commit) return;
      throw new StoreError("review_pending", "This submission is already under review or approved");
    }
    task.status = input.status;
    task.commit = input.commit;
    task.file = input.file;
    this.addMessage(room, author, `${task.title} · ${input.summary}${input.commit ? ` · ${input.commit.slice(0, 12)}` : ""}`);
    await this.persist();
  }

  taskControl(roomId: string, deviceId: string, token: string, taskId: string) {
    const { room } = this.authenticateDevice(roomId, deviceId, token);
    const task = room.tasks.find((candidate) => candidate.id === taskId && candidate.targetDeviceId === deviceId);
    return { commandId: task?.commandId, active: Boolean(task && ["assigned", "acknowledged", "coding", "testing"].includes(task.status)) };
  }

  async cancelTask(roomId: string, token: string, taskId: string) {
    const room = this.authenticateAdmin(roomId, token);
    const task = room.tasks.find((candidate) => candidate.id === taskId);
    if (!task || task.status === "cancelled" || task.status === "approved") {
      throw new StoreError("task_not_cancelable", "This task is no longer active");
    }
    task.status = "cancelled";
    task.mergeAuthorized = undefined;
    this.addMessage(room, "Orchestrator", `Host cancelled ${task.title}.`);
    await this.persist();
  }

  async authorizeMerge(roomId: string, token: string, taskId: string, commit: string) {
    const room = this.authenticateAdmin(roomId, token);
    const task = room.tasks.find((candidate) => candidate.id === taskId);
    if (!task || task.status !== "approved" || task.commit !== commit || task.mergedAt) {
      throw new StoreError("stale_merge", "Authorize the approved commit before merging");
    }
    task.mergeAuthorized = commit;
    this.addMessage(room, "Orchestrator", `Host authorized merging ${task.title} at ${commit.slice(0, 12)}.`);
    await this.persist();
  }

  async finishMerge(roomId: string, token: string, taskId: string, commit: string, instance: string) {
    const room = this.authenticateAdmin(roomId, token);
    if (this.activeMain(roomId)?.instance !== instance) throw new StoreError("unauthorized_main_agent", "The main agent lease is no longer active");
    const task = room.tasks.find((candidate) => candidate.id === taskId);
    if (!task || task.commit !== commit || task.mergeAuthorized !== commit) throw new StoreError("stale_merge", "This commit is no longer authorized");
    task.mergedAt = now();
    task.mergeAuthorized = undefined;
    this.addMessage(room, "Orchestrator", `Integrated ${task.title} into the default branch.`);
    await this.persist();
  }

  async mergeFailed(roomId: string, token: string, taskId: string, commit: string, instance: string, feedback: string) {
    const room = this.authenticateAdmin(roomId, token);
    if (this.activeMain(roomId)?.instance !== instance) throw new StoreError("unauthorized_main_agent", "The main agent lease is no longer active");
    const task = room.tasks.find((candidate) => candidate.id === taskId);
    if (!task || task.commit !== commit || task.mergeAuthorized !== commit) throw new StoreError("stale_merge", "This commit is no longer authorized");
    task.mergeAuthorized = undefined;
    this.addMessage(room, "Orchestrator", `Could not integrate ${task.title}. ${feedback}`);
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

  private branch(device: DeviceRecord, sessionId: string, taskId: string) {
    return `agent-room/${device.id}/${hash(sessionId).slice(0, 12)}/${taskId}`;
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
