import { execFile, spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ServerMessage } from "@agent-room/protocol";

export type Assignment = Extract<ServerMessage, { type: "task.assigned" }>;

const execute = promisify(execFile);
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("AGENT_ROOM_")));

export function roomClient(server: string, roomId: string, token: string, deviceId?: string) {
  return async (path = "", body?: object) => {
    const response = await fetch(new URL(`/api/rooms/${encodeURIComponent(roomId)}${path}`, server), {
      method: body ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { "content-type": "application/json" } : {}),
        ...(deviceId ? { "x-agent-device": deviceId } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const error = await response.json() as { message?: string };
      throw new Error(error.message ?? `Room returned HTTP ${response.status}`);
    }
    return response.json();
  };
}

export async function checkout(repository: string) {
  const remote = new URL(repository);
  if (remote.protocol !== "https:" || remote.username || remote.password) throw new Error("Expected a credential-free HTTPS Git URL");
  const directory = await mkdtemp(join(tmpdir(), "agent-room-"));
  await git(directory, "clone", "--", remote.href, ".");
  return directory;
}

export async function git(directory: string, ...args: string[]) {
  const { stdout } = await execute("git", args, {
    cwd: directory, env: environment, timeout: 120_000, maxBuffer: 2_000_000,
  });
  return stdout.trim();
}

export function runAdapter(executable: string, directory: string, input: object) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, [], {
      cwd: directory, env: environment, stdio: ["pipe", "inherit", "inherit"],
      timeout: 15 * 60_000,
    });
    child.once("error", reject);
    child.stdin.on("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`Local adapter exited with ${signal ?? code}`));
    });
    child.stdin.end(JSON.stringify(input));
  });
}

export async function runAssignment(
  assignment: Assignment,
  adapter: string,
  request: ReturnType<typeof roomClient>,
) {
  const { task } = assignment;
  const report = (status: string, summary: string, commit?: string) =>
    request(`/tasks/${task.id}/progress`, { status, summary, commit, commandId: assignment.commandId });
  try {
    if (!task.repository || !task.branch) throw new Error("Task needs a repository and feature branch");
    const directory = await checkout(task.repository);
    console.log(`Task checkout: ${directory}`);
    const existing = await git(directory, "ls-remote", "--heads", "origin", task.branch);
    if (existing) {
      await git(directory, "switch", "--track", "-c", task.branch, `origin/${task.branch}`);
      try {
        await git(directory, "merge", "--no-edit", "origin/HEAD");
      } catch (error) {
        if (!await git(directory, "diff", "--name-only", "--diff-filter=U")) throw error;
      }
    } else {
      await git(directory, "switch", "-c", task.branch);
    }
    await report("coding", "Working on the assigned feature branch");
    const conflicts = await git(directory, "diff", "--name-only", "--diff-filter=U");
    const snapshot = await request() as { messages: Array<{ author: string; text: string }> };
    await runAdapter(adapter, directory, {
      ...task, conflicts: conflicts ? conflicts.split("\n") : [], messages: snapshot.messages.slice(-20),
    });
    if (await git(directory, "branch", "--show-current") !== task.branch) {
      throw new Error("The adapter switched away from the assigned branch");
    }
    await git(directory, "add", "--all");
    if (await git(directory, "status", "--porcelain")) {
      await git(directory, "commit", "-m", task.title);
    }
    const commit = await git(directory, "rev-parse", "HEAD");
    await git(directory, "push", "origin", `HEAD:refs/heads/${task.branch}`);
    await report("review", "Pushed the feature branch for review", commit);
  } catch (error) {
    console.error(error);
    await report("blocked", "Local execution failed. Check the connector logs.");
  }
}
