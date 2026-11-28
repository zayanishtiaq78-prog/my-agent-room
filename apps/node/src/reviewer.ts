import { setTimeout } from "node:timers/promises";
import { checkout, git, roomClient, runAdapter } from "./workflow.js";

const { AGENT_ROOM_SERVER, AGENT_ROOM_ID, AGENT_ROOM_OWNER_TOKEN, AGENT_ROOM_REVIEWER } = process.env;
if (!AGENT_ROOM_SERVER || !AGENT_ROOM_ID || !AGENT_ROOM_OWNER_TOKEN || !AGENT_ROOM_REVIEWER) {
  throw new Error("Set AGENT_ROOM_SERVER, AGENT_ROOM_ID, AGENT_ROOM_OWNER_TOKEN and AGENT_ROOM_REVIEWER");
}

const request = roomClient(AGENT_ROOM_SERVER, AGENT_ROOM_ID, AGENT_ROOM_OWNER_TOKEN);
type Submission = { id: string; title: string; status: string; branch?: string; commit?: string };

async function review(repository: string, task: Submission, adapter: string) {
  if (!task.branch || !task.commit) return;
  const { branch, commit } = task;
  const decide = (decision: string, feedback: string) =>
    request(`/tasks/${task.id}/review`, { decision, feedback, commit });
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
  try {
    await runAdapter(adapter, directory, { title: task.title, branch, commit, base });
  } catch (error) {
    console.error(error);
    await decide("revise", "The local review command failed. Ask the host for its test output, address the failure, and resubmit.");
    return;
  }
  if (process.env.AGENT_ROOM_PUSH_MERGES === "true") {
    if (await git(directory, "write-tree") !== mergedTree || await git(directory, "diff", "--name-only")) {
      throw new Error("The review command modified tracked files");
    }
    try {
      await git(directory, "rev-parse", "--verify", "MERGE_HEAD");
    } catch {
      await decide("approve", "The verified commit is already in the default branch.");
      return;
    }
    await git(directory, "commit", "-m", `Merge ${branch}`);
    await git(directory, "push", "origin", `HEAD:refs/heads/${base}`);
    await decide("approve", "Merge checks passed and the verified commit was merged.");
  } else {
    await decide("approve", "Merge checks passed. The verified commit is ready for the host to merge.");
  }
}

for (;;) {
  try {
    const room = await request() as { repository?: string; execution?: string; tasks: Submission[] };
    if (room.repository && room.execution !== "paused") {
      for (const task of room.tasks.filter((item) => item.status === "review")) {
        await review(room.repository, task, AGENT_ROOM_REVIEWER);
      }
    }
  } catch (error) {
    console.error(error);
  }
  await setTimeout(3000);
}
