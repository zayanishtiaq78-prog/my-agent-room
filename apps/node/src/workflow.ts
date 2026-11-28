import { randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { CodexError, runCodex } from "@agent-room/protocol/codex";
import { workerReadinessProof, type ServerMessage } from "@agent-room/protocol";

import type { Submission } from "./receipt-store.js";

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

export function repositoryUrl(repository: string) {
  const remote = new URL(repository);
  if (remote.protocol !== "https:" || remote.username || remote.password || remote.search || remote.hash) {
    throw new Error("Expected a credential-free HTTPS Git URL");
  }
  const approved = process.env.AGENT_ROOM_APPROVED_REPOSITORY;
  if (approved && remote.href !== new URL(approved).href) {
    throw new Error("This repository differs from the one approved in the desktop helper");
  }
  return remote.href;
}

export async function checkout(repository: string) {
  const remote = repositoryUrl(repository);
  const directory = await mkdtemp(join(tmpdir(), "agent-room-"));
  await git(directory, "clone", "--", remote, ".");
  return directory;
}

export async function git(directory: string, ...args: string[]) {
  const { stdout } = await execute("git", args, {
    cwd: directory, env: environment, timeout: 120_000, maxBuffer: 2_000_000,
  });
  return stdout.trim();
}

export async function checkRepository(repository: string, write: boolean, cwd = process.cwd(), env: NodeJS.ProcessEnv = environment) {
  const remote = repositoryUrl(repository);
  const command = (...args: string[]) => execute("git", args, {
    cwd, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, timeout: 15_000,
  });
  try {
    await command("ls-remote", "--exit-code", "--", remote, "HEAD");
  } catch {
    throw new Error("Git read preflight failed. Check repository access and ensure it has an initial commit.");
  }
  if (!write) return;
  const scratch = await mkdtemp(join(tmpdir(), "agent-room-preflight-"));
  try {
    await command("-C", scratch, "init", "--quiet", "--template=");
    await command("-C", scratch, "-c", "user.name=Agent Room", "-c", "user.email=preflight@agent-room.invalid",
      "-c", `core.hooksPath=${scratch}`, "commit", "--quiet", "--allow-empty", "--no-gpg-sign", "-m", "Check push access");
    await command("-C", scratch, "push", "--dry-run", "--no-verify", "--porcelain", "--",
      remote, `HEAD:refs/heads/agent-room/preflight/${randomUUID()}`);
  } catch {
    throw new Error("Git push preflight failed. Check write access and your Git credentials for the shared repository.");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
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
  submissions: { get(commandId: string): Submission | undefined; save(commandId: string, value: Submission): Promise<void> },
) {
  const { task } = assignment;
  const report = (status: string, summary: string, commit?: string) =>
    request(`/tasks/${task.id}/progress`, { status, summary, commit, commandId: assignment.commandId });
  const previous = submissions.get(assignment.commandId);
  if (previous) {
    await deliverSubmission(assignment, previous, request);
    return;
  }
  let submission: Submission;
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
    const handoff = outcome === "token_exhausted";
    let commit: string;
    try {
      commit = await saveWork(directory, task.branch, handoff ? "Checkpoint before agent handoff" : task.title);
    } catch (error) {
      if (!handoff) throw error;
      console.error("Could not create handoff checkpoint:", error);
      await request(`/tasks/${task.id}/handoff`, {
        commandId: assignment.commandId, summary: "No new checkpoint was created. Resume from the last available work.",
      });
      return;
    }
    submission = { commit, directory, summary: handoff ? "Resume from the saved Git checkpoint." : summary, handoff };
  } catch (error) {
    console.error(error);
    const summary = error instanceof CodexError || (error instanceof Error && /^The checkout still has unresolved/.test(error.message))
      ? error.message : "Local execution failed. Check the connector logs.";
    await report("blocked", summary);
    return;
  }
  // Journal the exact commit before any remote side effect. A retry can then
  // confirm the remote head and report without running the worker again.
  await submissions.save(assignment.commandId, submission);
  await deliverSubmission(assignment, submission, request);
}

export async function deliverSubmission(
  { task, commandId }: Assignment,
  submission: Submission,
  request: ReturnType<typeof roomClient>,
) {
  const path = `/tasks/${task.id}`;
  if (submission.directory) {
    if (!task.repository || !task.branch) throw new Error("The saved submission has no repository or branch");
    const ref = `refs/heads/${task.branch}`;
    const repository = repositoryUrl(task.repository);
    const remoteMatches = async () => (await git(process.cwd(), "ls-remote", "--heads", "--", repository, ref))
      .split("\t")[0] === submission.commit;
    if (!await remoteMatches()) {
      await request(path + "/progress", { status: "coding", commandId, summary: "Publishing the saved feature branch" });
      // Push the journaled SHA even if the local checkout's HEAD has changed.
      try {
        await git(submission.directory, "push", "--", repository, `${submission.commit}:${ref}`);
      } catch (error) {
        if (!submission.handoff) throw error;
        // Only omit the checkpoint after the remote confirms the push did not land.
        if (!await remoteMatches()) {
          await request(path + "/handoff", { commandId, summary: "No new checkpoint was pushed. Resume from the last available work." });
          return;
        }
      }
    }
  }
  if (submission.handoff) {
    await request(path + "/handoff", { commandId, commit: submission.commit, summary: submission.summary });
  } else {
    await request(path + "/progress", { status: "review", commandId, commit: submission.commit, summary: submission.summary });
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
