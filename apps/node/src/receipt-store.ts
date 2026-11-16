import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ServerMessage } from "@agent-room/protocol";

type Assignment = Extract<ServerMessage, { type: "task.assigned" }>;
type ReceiptState = { assignments: Assignment[] };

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

  async record(assignment: Assignment) {
    if (this.state.assignments.some((candidate) => candidate.commandId === assignment.commandId)) {
      await this.persistence;
      return;
    }
    this.state.assignments.push(assignment);
    const write = this.persistence.then(async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      const temporaryPath = `${this.filePath}.${randomUUID()}.tmp`;
      await writeFile(temporaryPath, JSON.stringify(this.state, null, 2), { flush: true });
      await rename(temporaryPath, this.filePath);
    });
    this.persistence = write.catch(() => undefined);
    await write;
  }

  receipts() {
    return structuredClone(this.state.assignments);
  }
}
