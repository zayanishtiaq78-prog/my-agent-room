import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const agentSessionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  role: z.string().min(1).max(80),
  runtime: z.enum(["codex", "claude", "gemini", "kiro", "other"]),
  capabilities: z.array(z.string().min(1).max(80)).max(20).default([]),
});

export type AgentSession = z.infer<typeof agentSessionSchema>;

export function githubRepository(value: string) {
  const url = URL.parse(value);
  if (!url || url.origin !== "https://github.com" || url.username || url.password || url.search || url.hash
      || !/^\/[\w.-]+\/[\w.-]+\/?$/.test(url.pathname)) {
    throw new Error("Ask the host to use a credential-free HTTPS GitHub repository URL.");
  }
  return url.href;
}

export const createRoomRequestSchema = z.object({
  goal: z.string().min(1).max(2_000),
  ownerName: z.string().min(1).max(80),
  lobby: z.boolean().optional(),
  repository: z.url().refine((value) => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  }).optional(),
}).superRefine(({ lobby, repository }, context) => {
  if (!lobby) return;
  try {
    githubRepository(repository ?? "");
  } catch {
    context.addIssue({ code: "custom", path: ["repository"], message: "Enter an HTTPS GitHub repository URL." });
  }
});

export const registerDeviceRequestSchema = z.object({
  joinCode: z.string().regex(/^(?:[a-zA-Z0-9]{6}|[a-zA-Z0-9_-]{43})$/),
  name: z.string().min(1).max(80),
  ownerName: z.string().min(1).max(80),
  sessions: z.array(agentSessionSchema).min(1).superRefine((sessions, context) => {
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
  machineId: z.uuid().optional(),
  slots: z.number().int().positive().optional(),
});

export const deviceMessageSchema = z.discriminatedUnion("type", [
  deviceHelloSchema,
  z.object({ type: z.literal("worker.readiness"), proof: z.string().regex(/^[a-f0-9]{64}$/) }),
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

const commitSchema = z.string().regex(/^[a-f0-9]{40}$/);
const checkpointSchema = z.object({
  branch: z.string().regex(/^agent-room\/[a-f0-9-]{36}\/[a-f0-9]{12}(?:\/[a-f0-9-]{36})?$/),
  commit: commitSchema,
});

export const handoffRequestSchema = z.object({
  commandId: z.string().uuid(),
  summary: z.string().trim().min(1).max(2_000),
  commit: commitSchema.optional(),
});

export const serverMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("worker.challenge"), nonce: z.uuid() }),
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
      repository: z.string().optional(),
      branch: z.string().optional(),
      checkpoint: checkpointSchema.optional(),
      dependencies: z.array(checkpointSchema).optional(),
      handoffSummary: z.string().optional(),
    }),
  }),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);

export type ServerMessage = z.infer<typeof serverMessageSchema>;

export const roadmapRequestSchema = z.object({
  prompt: z.string().trim().min(1).max(2_000),
});

export const roadmapSchema = z.object({
  specification: z.string().trim().min(1).max(8_000),
  architecture: z.string().trim().min(1).max(8_000),
  tasks: z.array(z.object({
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().min(1).max(6_000),
    capability: z.string().trim().min(1).max(80),
    dependsOn: z.array(z.number().int().nonnegative()).optional(),
  })).min(1).max(20),
}).superRefine(({ tasks }, context) => {
  for (const [index, task] of tasks.entries()) {
    const dependencies = task.dependsOn ?? [];
    if (new Set(dependencies).size !== dependencies.length || dependencies.some((dependency) => dependency >= index)) {
      context.addIssue({ code: "custom", path: ["tasks", index, "dependsOn"], message: "Dependencies must reference distinct earlier tasks" });
    }
  }
});

export type Roadmap = z.infer<typeof roadmapSchema>;

export const executionRequestSchema = z.object({ action: z.enum(["approve", "pause"]) });
export const chatRequestSchema = z.object({ text: z.string().trim().min(1).max(2_000) });
export const reviewRequestSchema = z.object({
  decision: z.enum(["approve", "revise"]),
  feedback: z.string().trim().min(1).max(2_000),
  commit: commitSchema,
});
export const progressRequestSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.enum(["coding", "testing", "blocked"]),
    commandId: z.string().uuid().optional(),
    summary: z.string().trim().min(1).max(2_000),
    file: z.string().trim().max(240).optional(),
  }),
  z.object({
    status: z.literal("review"),
    commandId: z.string().uuid().optional(),
    summary: z.string().trim().min(1).max(2_000),
    commit: commitSchema,
  }),
]);


export function workerReadinessProof(nonce: string) {
  return createHash("sha256").update(`agent-room-readiness:${nonce}`).digest("hex");
}

export async function localMachineId() {
  const path = process.env.AGENT_ROOM_MACHINE_ID_FILE ?? join(homedir(), ".agent-room-machine-id");
  try {
    return z.uuid().parse((await readFile(path, "utf8")).trim());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const id = randomUUID();
  try {
    await writeFile(path, id, { flag: "wx", mode: 0o600 });
    return id;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return z.uuid().parse((await readFile(path, "utf8")).trim());
  }
}
