import { randomUUID } from "node:crypto";
import { localMachineId, type Roadmap } from "@agent-room/protocol";
import { CodexError, probeCodex, runCodex } from "@agent-room/protocol/codex";
import { setTimeout } from "node:timers/promises";
import { planProject } from "./planner.js";
import { ReviewRetry } from "./review-retry.js";
import { checkRepository, checkout, git, roomClient, runAdapter } from "./workflow.js";

const { AGENT_ROOM_SERVER, AGENT_ROOM_ID, AGENT_ROOM_OWNER_TOKEN, AGENT_ROOM_REVIEWER } = process.env;
if (!AGENT_ROOM_SERVER || !AGENT_ROOM_ID || !AGENT_ROOM_OWNER_TOKEN) {
  throw new Error("Set AGENT_ROOM_SERVER, AGENT_ROOM_ID, AGENT_ROOM_OWNER_TOKEN");
}

const request = roomClient(AGENT_ROOM_SERVER, AGENT_ROOM_ID, AGENT_ROOM_OWNER_TOKEN);
const instance = randomUUID();
const machineId = await localMachineId();
const lease = (action: "ready" | "stop" = "ready") => request("/main-agent", { instance, machineId, action });
try {
  const room = await request() as { repository?: string; lobby?: boolean };
  if (!room.repository) throw new Error("The room has no shared repository");
  await checkRepository(room.repository, false);
  if (room.lobby || !AGENT_ROOM_REVIEWER) {
    await probeCodex();
  }
  await lease();
  if (process.connected) process.send?.({ type: "agent-room.ready" });
} catch (error) {
  const message = error instanceof Error ? error.message : "The main agent could not start";
  if (process.connected) process.send?.({ type: "agent-room.start-error", message });
  console.error("Main agent setup failed:", message);
  process.exit(1);
}

let leaseActive = true;
let renewing = false;
const heartbeat = setInterval(async () => {
  if (renewing) return;
  renewing = true;
  try {
    await lease();
    leaseActive = true;
  } catch (error) {
    leaseActive = false;
    console.error("Main agent lease unavailable:", error);
  } finally {
    renewing = false;
  }
}, 7000);
let planning = false;
let completedPlan: { id: string; result: { roadmap: Roadmap } | { error: string } } | undefined;
async function pollPlan() {
  if (planning || !leaseActive) return;
  planning = true;
  try {
    const { job } = await request("/main-agent/roadmap", { action: "claim", instance }) as {
      job: { id: string; prompt: string; repository: string } | null;
    };
    if (!job) { completedPlan = undefined; return; }
    if (completedPlan?.id !== job.id) {
      try {
        completedPlan = { id: job.id, result: { roadmap: await planProject(job.prompt, job.repository) } };
      } catch (error) {
        console.error("Roadmap planning failed:", error);
        completedPlan = { id: job.id, result: { error: error instanceof CodexError
          || (error instanceof Error && error.message.startsWith("The host could not clone"))
          ? error.message : "Codex did not return a valid roadmap. Try drafting it again." } };
      }
    }
    await request("/main-agent/roadmap", { action: "complete", instance, ...completedPlan });
  } catch (error) {
    console.error("Roadmap delivery failed:", error);
  } finally {
    planning = false;
  }
}
const planningPoll = setInterval(() => void pollPlan(), 2000);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    clearInterval(heartbeat);
    clearInterval(planningPoll);
    await lease("stop").catch(console.error);
    process.exit(0);
  });
}

type Submission = { id: string; commandId: string; title: string; status: string; branch?: string; commit?: string; mergeAuthorized?: string };

async function review(repository: string, task: Submission, adapter?: string, legacyAutoMerge = false) {
  if (!task.branch || !task.commit) return;
  const { branch, commit } = task;
  const authorized = task.status === "approved" && task.mergeAuthorized === commit;
  const decide = async (decision: string, feedback: string) => {
    if (!leaseActive) return;
    await lease();
    if (authorized) {
      if (decision === "revise") {
        await request(`/tasks/${task.id}/merge`, { action: "fail", feedback: feedback.slice(0, 950), commit, instance });
      }
      return;
    }
    await request(`/tasks/${task.id}/review`, { decision, feedback, commit });
  };
  const directory = await checkout(repository);
  console.log(`Review checkout: ${directory}`);
  await git(directory, "fetch", "origin", `refs/heads/${branch}`);
  if (await git(directory, "rev-parse", "FETCH_HEAD") !== commit) {
    await decide("revise", "The remote branch head differs from the submitted commit. Push and submit the same commit.");
    return;
  }
  const defaultRef = await git(directory, "symbolic-ref", "refs/remotes/origin/HEAD");
  const base = defaultRef.replace("refs/remotes/origin/", "");
  try {
    await git(directory, "merge", "--no-commit", "--no-ff", commit);
  } catch (error) {
    console.error(error);
    await decide("revise", `Merge into ${base} failed. Integrate the latest default branch and resolve conflicts before resubmitting.`);
    return;
  }
  const mergedTree = await git(directory, "write-tree");
  const baseCommit = await git(directory, "rev-parse", "HEAD");
  let feedback = "Merge checks passed.";
  if (adapter) {
    try {
      await runAdapter(adapter, directory, { title: task.title, branch, commit, base });
    } catch (error) {
      console.error(error);
      await decide("revise", "The local review command failed. Ask the host for its test output, address the failure, and resubmit.");
      return;
    }
  } else {
    const result = JSON.parse(await runCodex(
      "Review the proposed merge already staged in this worktree (git diff --cached HEAD). Inspect code and run the repository's available relevant tests. Approve only if validation passed, or request concrete revisions. Do not edit files, stage, commit, or push. State tests run and their results. Task context: "
        + JSON.stringify({ title: task.title, branch, commit, base }),
      { cwd: directory, write: true, timeout: 8 * 60_000, schema: {
        type: "object", additionalProperties: false, required: ["decision", "feedback"],
        properties: { decision: { type: "string", enum: ["approve", "revise"] }, feedback: { type: "string" } },
      } },
    )) as { decision?: string; feedback?: string };
    if ((result.decision !== "approve" && result.decision !== "revise") || typeof result.feedback !== "string" || !result.feedback.trim()) {
      throw new Error("Codex returned an invalid review decision");
    }
    feedback = result.feedback.trim().slice(0, 1750);
    if (result.decision === "revise") {
      await decide("revise", feedback);
      return;
    }
  }
  if (await git(directory, "rev-parse", "HEAD") !== baseCommit
    || await git(directory, "write-tree") !== mergedTree || await git(directory, "diff", "--name-only")) {
    throw new Error("The review command modified tracked files");
  }
  if (authorized || legacyAutoMerge) {
    const complete = () => authorized
      ? request(`/tasks/${task.id}/merge`, { action: "complete", commit, instance })
      : decide("approve", feedback + " The verified commit was merged.");
    const mergeHead = await git(directory, "rev-parse", "--verify", "MERGE_HEAD").catch(() => "");
    if (!mergeHead) {
      await git(directory, "merge-base", "--is-ancestor", commit, "HEAD");
      await complete();
      return;
    }
    if (mergeHead !== commit) throw new Error("The proposed merge head changed during validation");
    if (!leaseActive) return;
    await lease();
    const current = await request() as { tasks: Submission[]; execution?: string };
    if (current.execution === "paused" || !current.tasks.some((item) => item.id === task.id && item.commit === commit
      && (authorized ? item.mergeAuthorized === commit : item.status === "review"))) return;
    await git(directory, "commit", "-m", `Merge ${branch}`);
    try {
      await git(directory, "push", "origin", `HEAD:refs/heads/${base}`);
    } catch (error) {
      console.error(error);
      await decide("revise", "Git rejected the merge. Check branch protection, write permissions, or a concurrent update.");
      return;
    }
    await complete();
  } else {
    await decide("approve", feedback + " The verified commit is ready for the host to merge.");
  }
}

const reviewRetries = new ReviewRetry();
const reviewKey = (task: Submission) => JSON.stringify([task.id, task.commandId, task.commit, task.status]);

for (;;) {
  try {
    const room = await request() as { repository?: string; execution?: string; tasks: Submission[]; lobby?: boolean };
    const pending = room.tasks.filter((item) => item.status === "review" || (item.status === "approved" && item.mergeAuthorized));
    reviewRetries.retain(new Set(pending.map(reviewKey)));
    if (leaseActive && room.repository && room.execution !== "paused") {
      for (const task of pending) {
        const key = reviewKey(task);
        if (!reviewRetries.canAttempt(key)) continue;
        try {
          await review(room.repository, task, AGENT_ROOM_REVIEWER, !room.lobby && process.env.AGENT_ROOM_PUSH_MERGES === "true");
          reviewRetries.clear(key);
        } catch (error) {
          console.error(error);
          if (reviewRetries.failed(key)) {
            await request("/chat", {
              text: `Automatic review stopped for ${task.title} after four failed attempts. Check the main agent’s terminal or review it manually.`,
            }).catch(console.error);
          }
        }
      }
    }
  } catch (error) {
    console.error(error);
  }
  await setTimeout(3000);
}
