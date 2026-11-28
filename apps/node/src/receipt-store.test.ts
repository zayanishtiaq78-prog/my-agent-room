import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { ReceiptStore } from "./receipt-store.js";

const assignment = {
  type: "task.assigned" as const,
  commandId: "bd771fb0-ef9e-4a8c-988a-71e06e3522a1",
  task: {
    id: "f5bd0579-694a-40ee-ae7b-3e5474acff83",
    title: "Durable receipt",
    description: "Persist before acknowledging",
    targetDeviceId: "8dd4df5d-293c-4ea9-83d4-4eb55bfa2bb7",
    targetSessionId: "lead",
  },
};

describe("ReceiptStore", () => {
  it("persists an assignment idempotently before acknowledgement", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agent-room-inbox-"));
    const filePath = join(directory, "inbox.json");
    const store = new ReceiptStore(filePath);
    await store.load();

    await store.record(assignment);
    await store.record(assignment);

    const restarted = new ReceiptStore(filePath);
    await restarted.load();
    expect(restarted.receipts()).toEqual([assignment]);
  });
});

it("persists a pushed submission so a restarted connector can report it without running the worker again", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agent-room-submissions-"));
  const path = join(directory, "inbox.json");
  const store = new ReceiptStore(path);
  const result = { commit: "a".repeat(40), summary: "Pushed for review" };
  await store.save("command", result);
  const restarted = new ReceiptStore(path);
  await restarted.load();
  expect(restarted.get("command")).toEqual(result);
});
