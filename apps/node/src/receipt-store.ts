import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ServerMessage } from "@agent-room/protocol";

type Assignment = Extract<ServerMessage, { type: "task.assigned" }>;
export type Submission = { commit: string; summary: string; directory?: string; handoff?: boolean };
type ReceiptState = { assignments: Assignment[]; submissions?: Record<string, Submission> };

export class ReceiptStore {
  private state: ReceiptState = { assignments: [] };
  private persistence = Promise.resolve();

  constructor(private readonly filePath: string) {}

  async load() {
    try {
      this.state = JSON.parse(await readFile(this.filePath, "utf8")) as ReceiptState;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  record(assignment: Assignment) {
    return this.update((state) => {
      if (state.assignments.some((candidate) => candidate.commandId === assignment.commandId)) return;
      return { ...state, assignments: [...state.assignments, assignment] };
    });
  }

  get(commandId: string) {
    return this.state.submissions?.[commandId];
  }

  save(commandId: string, submission: Submission) {
    return this.update((state) => ({
      ...state, submissions: { ...state.submissions, [commandId]: submission },
    }));
  }

  private update(change: (state: ReceiptState) => ReceiptState | undefined) {
    const write = this.persistence.then(async () => {
      const next = change(this.state);
      if (!next) return;
      await mkdir(dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      await writeFile(temporaryPath, JSON.stringify(next, null, 2), { flush: true, mode: 0o600 });
      await rename(temporaryPath, this.filePath);
      this.state = next;
    });
    this.persistence = write.catch(() => undefined);
    return write;
  }

  receipts() {
    return structuredClone(this.state.assignments);
  }
}
