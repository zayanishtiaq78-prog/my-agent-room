import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { RoomStore } from "./store.js";

const session = { id: "lead", name: "Lead", role: "lead", runtime: "codex" as const, capabilities: [] };

async function setupStore() {
  const directory = await mkdtemp(join(tmpdir(), "agent-room-store-"));
  const filePath = join(directory, "state.json");
  const store = new RoomStore(filePath);
  await store.load();
  const room = await store.createRoom("Prove federation", "Owner");
  const deviceA = await store.registerDevice(room.roomId, {
    joinCode: room.joinCode, name: "Device A", ownerName: "Owner A", sessions: [session],
  });
  const deviceB = await store.registerDevice(room.roomId, {
    joinCode: room.joinCode, name: "Device B", ownerName: "Owner B", sessions: [session],
  });
  return { store, filePath, room, deviceA, deviceB };
}

describe("RoomStore", () => {
  it("routes duplicate session IDs by device and session pair", async () => {
    const { store, room, deviceA, deviceB } = await setupStore();

    const created = await store.createTask(room.roomId, room.adminToken, {
      title: "Device B task", description: "Deliver only to B",
      targetDeviceId: deviceB.deviceId, targetSessionId: session.id,
    });

    expect(created.deviceId).toBe(deviceB.deviceId);
    expect(created.deviceId).not.toBe(deviceA.deviceId);
    expect(created.task.targetDeviceId).toBe(deviceB.deviceId);
    expect(store.snapshot(room.roomId, room.adminToken).events).toContainEqual(expect.objectContaining({
      type: "task.assigned",
      data: expect.objectContaining({ targetDeviceId: deviceB.deviceId, targetSessionId: session.id }),
    }));
  });

  it("rejects a device and session pair that is not authorized", async () => {
    const { store, room, deviceB } = await setupStore();

    await expect(store.createTask(room.roomId, room.adminToken, {
      title: "Unknown target", description: "Must be rejected",
      targetDeviceId: deviceB.deviceId, targetSessionId: "not-authorized",
    })).rejects.toMatchObject({ code: "unknown_session" });
  });

  it("binds acknowledgement to the authenticated device, command, task, and session", async () => {
    const { store, room, deviceA, deviceB } = await setupStore();
    const { task } = await store.createTask(room.roomId, room.adminToken, {
      title: "Device B task", description: "Only B may acknowledge",
      targetDeviceId: deviceB.deviceId, targetSessionId: session.id,
    });

    await expect(store.acknowledgeTask(room.roomId, deviceA.deviceId, {
      commandId: task.commandId, taskId: task.id, sessionId: task.targetSessionId,
    })).rejects.toMatchObject({ code: "unauthorized_acknowledgement" });
    await expect(store.acknowledgeTask(room.roomId, deviceB.deviceId, {
      commandId: task.commandId, taskId: "wrong-task", sessionId: task.targetSessionId,
    })).rejects.toMatchObject({ code: "unauthorized_acknowledgement" });

    expect(store.snapshot(room.roomId, room.adminToken).tasks[0]?.status).toBe("assigned");
  });

  it("makes duplicate acknowledgement one durable state transition and event", async () => {
    const { store, room, deviceB } = await setupStore();
    const { task } = await store.createTask(room.roomId, room.adminToken, {
      title: "Device B task", description: "Acknowledge idempotently",
      targetDeviceId: deviceB.deviceId, targetSessionId: session.id,
    });
    const acknowledgement = {
      commandId: task.commandId, taskId: task.id, sessionId: task.targetSessionId,
    };

    await store.acknowledgeTask(room.roomId, deviceB.deviceId, acknowledgement);
    const first = store.snapshot(room.roomId, room.adminToken);
    await store.acknowledgeTask(room.roomId, deviceB.deviceId, acknowledgement);
    const second = store.snapshot(room.roomId, room.adminToken);

    expect(second.tasks[0]).toMatchObject({
      id: task.id, commandId: task.commandId, status: "acknowledged",
      acknowledgedAt: first.tasks[0]?.acknowledgedAt,
    });
    expect(second.events.filter((event) => event.type === "task.acknowledged")).toHaveLength(1);
  });

  it("recovers acknowledged state after restart and resets presence to offline", async () => {
    const { store, filePath, room, deviceB } = await setupStore();
    await store.markDevice(room.roomId, deviceB.deviceId, "online");
    const { task } = await store.createTask(room.roomId, room.adminToken, {
      title: "Durable task", description: "Survive restart",
      targetDeviceId: deviceB.deviceId, targetSessionId: session.id,
    });
    await store.acknowledgeTask(room.roomId, deviceB.deviceId, {
      commandId: task.commandId, taskId: task.id, sessionId: task.targetSessionId,
    });

    const restarted = new RoomStore(filePath);
    await restarted.load();
    const snapshot = restarted.snapshot(room.roomId, room.adminToken);

    expect(snapshot.tasks[0]).toMatchObject({ id: task.id, status: "acknowledged" });
    expect(snapshot.devices.find((device) => device.id === deviceB.deviceId)?.status).toBe("offline");
    expect(restarted.pendingTasks(room.roomId, deviceB.deviceId)).toEqual([]);
  });

  it("serializes overlapping mutations into reloadable JSON without losing devices", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agent-room-store-"));
    const filePath = join(directory, "state.json");
    const store = new RoomStore(filePath);
    await store.load();
    const room = await store.createRoom("Concurrent persistence", "Owner");

    await Promise.all(Array.from({ length: 12 }, async (_, index) => store.registerDevice(room.roomId, {
      joinCode: room.joinCode,
      name: `Device ${index}`,
      ownerName: `Owner ${index}`,
      sessions: [{ ...session, id: `lead-${index}` }],
    })));

    const restarted = new RoomStore(filePath);
    await expect(restarted.load()).resolves.toBeUndefined();
    expect(restarted.snapshot(room.roomId, room.adminToken).devices).toHaveLength(12);
  });
});
