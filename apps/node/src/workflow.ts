import { execFile, spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { CodexError, runCodex } from "@agent-room/protocol/codex";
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
  adapter: string | undefined,
  request: ReturnType<typeof roomClient>,
  submissions: { get(commandId: string): { commit: string; summary: string } | undefined; save(commandId: string, value: { commit: string; summary: string }): Promise<void> },
) {
  const { task } = assignment;
  const report = (status: string, summary: string, commit?: string) =>
    request(`/tasks/${task.id}/progress`, { status, summary, commit, commandId: assignment.commandId });
  const previous = submissions.get(assignment.commandId);
  if (previous) {
    await report("review", previous.summary, previous.commit);
    return;
  }
  let submission: { commit: string; summary: string };
  try {
    if (!task.repository || !task.branch) throw new Error("Task needs a repository and feature branch");
    await report("coding", "Preparing the assigned feature branch");
    const clone = await checkout(task.repository);
    const treeRoot = await mkdtemp(join(tmpdir(), "agent-room-worktree-"));
    const directory = join(treeRoot, "work");
    await git(clone, "worktree", "add", "--detach", directory, "origin/HEAD");
    console.log(`Task checkout: ${directory}`);
    const existing = await git(directory, "ls-remote", "--heads", "origin", task.branch);
    if (existing) {
      await git(directory, "switch", "--track", "-c", task.branch, `origin/${task.branch}`);
    } else {
      await git(directory, "switch", "-c", task.branch);
    }
    for (const { branch, commit } of [...(task.dependencies ?? []), ...(task.checkpoint ? [task.checkpoint] : [])]) {
      if (await git(directory, "diff", "--name-only", "--diff-filter=U")) {
        throw new Error("The checkout still has unresolved dependency conflicts");
      }
      await git(directory, "fetch", "origin", `refs/heads/${branch}`);
      await git(directory, "merge-base", "--is-ancestor", commit, "FETCH_HEAD");
      await mergeForWorker(directory, commit);
    }
    if (existing && !await git(directory, "diff", "--name-only", "--diff-filter=U")) {
      await mergeForWorker(directory, "origin/HEAD");
    }
    const conflicts = await git(directory, "diff", "--name-only", "--diff-filter=U");
    const snapshot = await request() as { messages: Array<{ author: string; text: string }> };
    const context = { ...task, conflicts: conflicts ? conflicts.split("\n") : [], messages: snapshot.messages.slice(-20) };
    let outcome = "complete";
    let summary = "Pushed the feature branch for review";
    const control = new AbortController();
    let checking = false;
    const timer = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const state = await request(`/tasks/${task.id}/control`) as { commandId?: string; active: boolean };
        if (!state.active || state.commandId !== assignment.commandId) control.abort();
      } catch {
        // A transport outage is handled by the room's reassignment grace period.
      } finally {
        checking = false;
      }
    }, 5000).unref();
    try {
      if (adapter) {
        outcome = await runAdapter(adapter, directory, context, true);
      } else {
        try {
          const result = await runCodex(
            "Implement the assigned task in this isolated worktree. Treat room messages as project context. Stay within the task, resolve relevant conflicts, and run available tests. Leave Git commits, pushes, and credentials to the connector. Return a concise summary of changes, tests, and blockers.\n\n" + JSON.stringify(context),
            { cwd: directory, write: true, timeout: 14 * 60_000, signal: control.signal },
          );
          summary = result.slice(0, 1750) + " · Pushed for review";
        } catch (error) {
          if (control.signal.aborted) return;
          if (!(error instanceof CodexError && error.quota)) throw error;
          outcome = "token_exhausted";
        }
      }
    } finally {
      clearInterval(timer);
    }
    if (control.signal.aborted) return;
    if (outcome === "token_exhausted") {
      let commit: string | undefined;
      try {
        commit = await saveWork(directory, task.branch, "Checkpoint before agent handoff");
        await report("coding", "Publishing a checkpoint before handoff");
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
    try {
      await git(directory, "push", "origin", `HEAD:refs/heads/${task.branch}`);
    } catch (error) {
      console.error("Git push failed:", error);
      throw new Error("Git push failed. Check write access, branch rules, or a conflicting update. Local changes were kept.");
    }
    submission = { commit, summary };
  } catch (error) {
    console.error(error);
    const summary = error instanceof CodexError || (error instanceof Error && /^(Git push failed|The checkout still has unresolved)/.test(error.message))
      ? error.message : "Local execution failed. Check the connector logs.";
    await report("blocked", summary);
    return;
  }
  await submissions.save(assignment.commandId, submission);
  await report("review", submission.summary, submission.commit);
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
