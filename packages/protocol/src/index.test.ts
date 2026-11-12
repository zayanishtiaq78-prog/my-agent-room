import { describe, expect, it } from "vitest";
import { deviceMessageSchema, registerDeviceRequestSchema } from "./index.js";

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

  it("rejects an unauthenticated hello shape", () => {
    const result = deviceMessageSchema.safeParse({
      type: "device.hello",
      roomId: "not-a-room",
      deviceId: "not-a-device",
      deviceToken: "short",
    });

    expect(result.success).toBe(false);
  });
});
