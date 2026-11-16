import { z } from "zod";

export const agentSessionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  role: z.string().min(1).max(80),
  runtime: z.enum(["codex", "claude", "gemini", "kiro", "other"]),
  capabilities: z.array(z.string().min(1).max(80)).max(20).default([]),
});

export type AgentSession = z.infer<typeof agentSessionSchema>;

export const createRoomRequestSchema = z.object({
  goal: z.string().min(1).max(2_000),
  ownerName: z.string().min(1).max(80),
});

export const registerDeviceRequestSchema = z.object({
  joinCode: z.string().length(6),
  name: z.string().min(1).max(80),
  ownerName: z.string().min(1).max(80),
  sessions: z.array(agentSessionSchema).min(1).max(20).superRefine((sessions, context) => {
    const sessionIds = new Set<string>();
    for (const [index, session] of sessions.entries()) {
      if (sessionIds.has(session.id)) {
        context.addIssue({
          code: "custom", path: [index, "id"], message: "Session IDs must be unique within a device",
        });
      }
      sessionIds.add(session.id);
    }
  }),
});

export const createTaskRequestSchema = z.object({
  title: z.string().min(1).max(160),
  description: z.string().min(1).max(8_000),
  targetDeviceId: z.string().uuid(),
  targetSessionId: z.string().min(1),
});

export const deviceHelloSchema = z.object({
  type: z.literal("device.hello"),
  roomId: z.string().uuid(),
  deviceId: z.string().uuid(),
  deviceToken: z.string().min(20),
});

export const deviceMessageSchema = z.discriminatedUnion("type", [
  deviceHelloSchema,
  z.object({ type: z.literal("device.heartbeat"), at: z.string().datetime() }),
  z.object({
    type: z.literal("task.acknowledged"),
    commandId: z.string().uuid(),
    taskId: z.string().uuid(),
    sessionId: z.string().min(1),
    at: z.string().datetime(),
  }),
]);

export type DeviceMessage = z.infer<typeof deviceMessageSchema>;

export const serverMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("room.welcome"), roomId: z.string().uuid(), deviceId: z.string().uuid() }),
  z.object({
    type: z.literal("task.assigned"),
    commandId: z.string().uuid(),
    task: z.object({
      id: z.string().uuid(),
      title: z.string(),
      description: z.string(),
      targetDeviceId: z.string().uuid(),
      targetSessionId: z.string(),
    }),
  }),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);

export type ServerMessage = z.infer<typeof serverMessageSchema>;
