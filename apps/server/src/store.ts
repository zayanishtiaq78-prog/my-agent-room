import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AgentSession } from "@agent-room/protocol";

type DeviceRecord = {
  id: string;
  name: string;
  ownerName: string;
  tokenHash: string;
  sessions: AgentSession[];
  status: "online" | "offline";
  lastSeenAt: string;
};

type TaskRecord = {
  id: string;
  commandId: string;
  title: string;
  description: string;
  targetSessionId: string;
  status: "assigned" | "acknowledged";
  createdAt: string;
  acknowledgedAt?: string;
};

type RoomRecord = {
  id: string;
  goal: string;
  ownerName: string;
  joinCode: string;
  adminTokenHash: string;
  createdAt: string;
  devices: DeviceRecord[];
  tasks: TaskRecord[];
  events: Array<{ id: string; type: string; at: string; data: Record<string, unknown> }>;
};

type State = { rooms: RoomRecord[] };

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
const joinCode = () => randomBytes(6).toString("base64url").replace(/[^A-Z0-9]/gi, "").toUpperCase().slice(0, 6).padEnd(6, "X");
const now = () => new Date().toISOString();

export class RoomStore {
  private state: State = { rooms: [] };

  constructor(private readonly filePath: string) {}

  async load() {
    try {
      this.state = JSON.parse(await readFile(this.filePath, "utf8")) as State;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  async createRoom(goal: string, ownerName: string) {
    const adminToken = secret();
    const room: RoomRecord = {
      id: randomUUID(), goal, ownerName, joinCode: joinCode(), adminTokenHash: hash(adminToken),
      createdAt: now(), devices: [], tasks: [], events: [],
    };
    this.addEvent(room, "room.created", { ownerName, goal });
    this.state.rooms.push(room);
    await this.persist();
    return { roomId: room.id, joinCode: room.joinCode, adminToken };
  }

  async registerDevice(roomId: string, input: { name: string; ownerName: string; joinCode: string; sessions: AgentSession[] }) {
    const room = this.requireRoom(roomId);
    if (room.joinCode !== input.joinCode.toUpperCase()) throw new StoreError("invalid_join_code", "Invalid room code");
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

  async markDevice(roomId: string, deviceId: string, status: "online" | "offline") {
    const room = this.requireRoom(roomId);
    const device = room.devices.find((candidate) => candidate.id === deviceId);
    if (!device) return;
    device.status = status;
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

  async createTask(roomId: string, token: string, input: { title: string; description: string; targetSessionId: string }) {
    const room = this.authenticateAdmin(roomId, token);
    const target = room.devices.flatMap((device) => device.sessions.map((session) => ({ device, session })))
      .find(({ session }) => session.id === input.targetSessionId);
    if (!target) throw new StoreError("unknown_session", "The target session is not registered in this room");
    const task: TaskRecord = {
      id: randomUUID(), commandId: randomUUID(), title: input.title, description: input.description,
      targetSessionId: input.targetSessionId, status: "assigned", createdAt: now(),
    };
    room.tasks.push(task);
    this.addEvent(room, "task.assigned", { taskId: task.id, commandId: task.commandId, targetSessionId: task.targetSessionId });
    await this.persist();
    return { task, deviceId: target.device.id };
  }

  async acknowledgeTask(roomId: string, commandId: string) {
    const room = this.requireRoom(roomId);
    const task = room.tasks.find((candidate) => candidate.commandId === commandId);
    if (!task || task.status === "acknowledged") return;
    task.status = "acknowledged";
    task.acknowledgedAt = now();
    this.addEvent(room, "task.acknowledged", { taskId: task.id, commandId });
    await this.persist();
  }

  snapshot(roomId: string, token: string) {
    const room = this.authenticateAdmin(roomId, token);
    return {
      id: room.id, goal: room.goal, ownerName: room.ownerName, createdAt: room.createdAt,
      devices: room.devices.map(({ tokenHash: _tokenHash, ...device }) => device),
      tasks: room.tasks, events: room.events,
    };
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
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.tmp`;
    await writeFile(temporaryPath, JSON.stringify(this.state, null, 2));
    await rename(temporaryPath, this.filePath);
  }
}

export class StoreError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
