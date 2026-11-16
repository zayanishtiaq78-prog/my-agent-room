import { describe, expect, it } from "vitest";
import { createTaskRequestSchema, deviceMessageSchema, registerDeviceRequestSchema, serverMessageSchema } from "./index.js";

describe("Agent Room protocol", () => {
  it("accepts a device with an explicitly authorized session", () => {
    const result = registerDeviceRequestSchema.safeParse({
      joinCode: "ABC123",
      name: "Medhansh MacBook",
      ownerName: "Medhansh",
      sessions: [{ id: "frontend-lead", name: "Frontend lead", role: "lead", runtime: "codex" }],
    });

    expect(result.success).toBe(true);
  });

  it("rejects ambiguous duplicate session IDs within one device", () => {
    const result = registerDeviceRequestSchema.safeParse({
      joinCode: "ABC123",
      name: "Device B",
      ownerName: "Owner B",
      sessions: [
        { id: "lead", name: "First lead", role: "lead", runtime: "codex" },
        { id: "lead", name: "Second lead", role: "lead", runtime: "claude" },
      ],
    });

    expect(result.success).toBe(false);
  });

  it("rejects an unauthenticated hello shape", () => {
    const result = deviceMessageSchema.safeParse({
      type: "device.hello",
      roomId: "not-a-room",
      deviceId: "not-a-device",
      deviceToken: "short",
    });

    expect(result.success).toBe(false);
  });

  it("requires a device-scoped task destination", () => {
    expect(createTaskRequestSchema.safeParse({
      title: "Implement transport",
      description: "Prove targeted delivery",
      targetDeviceId: "8dd4df5d-293c-4ea9-83d4-4eb55bfa2bb7",
      targetSessionId: "lead",
    }).success).toBe(true);

    expect(createTaskRequestSchema.safeParse({
      title: "Implement transport",
      description: "Prove targeted delivery",
      targetSessionId: "lead",
    }).success).toBe(false);
  });

  it("preserves the device-scoped destination in assigned messages", () => {
    const result = serverMessageSchema.safeParse({
      type: "task.assigned",
      commandId: "bd771fb0-ef9e-4a8c-988a-71e06e3522a1",
      task: {
        id: "f5bd0579-694a-40ee-ae7b-3e5474acff83",
        title: "Implement transport",
        description: "Prove targeted delivery",
        targetDeviceId: "8dd4df5d-293c-4ea9-83d4-4eb55bfa2bb7",
        targetSessionId: "lead",
      },
    });

    expect(result.success).toBe(true);
    if (result.success && result.data.type === "task.assigned") {
      expect(result.data.task.targetDeviceId).toBe("8dd4df5d-293c-4ea9-83d4-4eb55bfa2bb7");
    }
  });
});
