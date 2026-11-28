import { execFile, spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { workerReadinessProof, type ServerMessage } from "@agent-room/protocol";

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

export async function probeWorker(executable: string, nonce: string) {
  const proof = await new Promise<string>((resolve, reject) => {
    const child = execFile(executable, [], {
      env: environment, timeout: 10_000, killSignal: "SIGKILL", maxBuffer: 32_768,
    }, (error, stdout) => {
      if (error) reject(new Error(`Local readiness check failed: ${error.code ?? error.signal ?? "could not run worker"}`));
      else resolve(stdout.trim());
    });
    // A worker that exits early can close stdin before execFile reports its result.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(JSON.stringify({ type: "worker.readiness", nonce }));
  });
  if (proof !== workerReadinessProof(nonce)) {
    throw new Error("The worker must handle the worker.readiness message and return the expected proof");
  }
  return proof;
}

const tokenExhaustedExitCode = 42;

export function runAdapter(executable: string, directory: string, input: object, worker = false) {
  return new Promise<"complete" | "token_exhausted">((resolve, reject) => {
    const child = spawn(executable, [], {
      cwd: directory, env: environment, stdio: ["pipe", "inherit", "inherit"],
      timeout: 15 * 60_000,
    });
    child.once("error", reject);
    child.stdin.on("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve("complete");
      else if (worker && code === tokenExhaustedExitCode) resolve("token_exhausted");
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
    await report("coding", "Preparing the assigned feature branch");
    const directory = await checkout(task.repository);
    console.log(`Task checkout: ${directory}`);
    const existing = await git(directory, "ls-remote", "--heads", "origin", task.branch);
    if (existing) {
      await git(directory, "switch", "--track", "-c", task.branch, `origin/${task.branch}`);
    } else {
      await git(directory, "switch", "-c", task.branch);
    }
    if (task.checkpoint) {
      const { branch, commit } = task.checkpoint;
      await git(directory, "fetch", "origin", `refs/heads/${branch}`);
      await git(directory, "merge-base", "--is-ancestor", commit, "FETCH_HEAD");
      await mergeForWorker(directory, commit);
    }
    if (existing && !await git(directory, "diff", "--name-only", "--diff-filter=U")) {
      await mergeForWorker(directory, "origin/HEAD");
    }
    const conflicts = await git(directory, "diff", "--name-only", "--diff-filter=U");
    const snapshot = await request() as { messages: Array<{ author: string; text: string }> };
    const outcome = await runAdapter(adapter, directory, {
      ...task, conflicts: conflicts ? conflicts.split("\n") : [], messages: snapshot.messages.slice(-20),
    }, true);
    if (outcome === "token_exhausted") {
      let commit: string | undefined;
      try {
        commit = await saveWork(directory, task.branch, "Checkpoint before agent handoff");
        await git(directory, "push", "origin", `HEAD:refs/heads/${task.branch}`);
      } catch (error) {
        console.error("Could not publish handoff checkpoint:", error);
        commit = undefined;
      }
      await request(`/tasks/${task.id}/handoff`, {
        commandId: assignment.commandId,
        summary: commit ? "Resume from the saved Git checkpoint." : "No new checkpoint was pushed. Resume from the last available work.",
        commit,
      });
      return;
    }
    const commit = await saveWork(directory, task.branch, task.title);
    await report("coding", "Publishing the feature branch for host validation");
    await git(directory, "push", "origin", `HEAD:refs/heads/${task.branch}`);
    await report("review", "Pushed the feature branch for review", commit);
  } catch (error) {
    console.error(error);
    await report("blocked", "Local execution failed. Check the connector logs.");
  }
}

async function saveWork(directory: string, branch: string, message: string) {
  if (await git(directory, "branch", "--show-current") !== branch) {
    throw new Error("The adapter switched away from the assigned branch");
  }
  if (await git(directory, "diff", "--name-only", "--diff-filter=U")) {
    throw new Error("The checkout still has unresolved merge conflicts");
  }
  await git(directory, "add", "--all");
  if (await git(directory, "status", "--porcelain")) {
    await git(directory, "commit", "-m", message);
  }
  return git(directory, "rev-parse", "HEAD");
}

async function mergeForWorker(directory: string, source: string) {
  try {
    await git(directory, "merge", "--no-edit", source);
  } catch (error) {
    if (!await git(directory, "diff", "--name-only", "--diff-filter=U")) throw error;
  }
}
