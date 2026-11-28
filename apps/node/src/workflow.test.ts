import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { ReceiptStore } from "./receipt-store.js";
import type { Assignment } from "./workflow.js";

it("journals before pushing and recovers a pushed commit after reporting fails", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agent-room-outbox-"));
  const fixture = join(directory, "remote.git");
  const seed = join(directory, "seed");
  const log = join(directory, "runs");
  const adapter = join(directory, "adapter");
  const repository = "https://git.example.test/outbox.git";
  const branch = "agent-room/test-outbox";
  const ref = `refs/heads/${branch}`;
  const git = (...args: string[]) => execFileSync("git", args, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
  git("init", "-q", "--bare", "-b", "main", fixture);
  git("init", "-q", "-b", "main", seed);
  git("-C", seed, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "seed", "--allow-empty");
  git("-C", seed, "push", fixture, "main");
  await writeFile(adapter, `#!${process.execPath}
const fs = require("node:fs");
fs.readFileSync(0);
fs.appendFileSync(${JSON.stringify(log)}, "run\\n");
fs.writeFileSync("feature.txt", "Test work");
`, { mode: 0o700 });
  vi.stubEnv("GIT_CONFIG_COUNT", "2");
  vi.stubEnv("GIT_CONFIG_KEY_0", `url.file://${fixture}.insteadOf`);
  vi.stubEnv("GIT_CONFIG_VALUE_0", repository);
  vi.stubEnv("GIT_CONFIG_KEY_1", "protocol.file.allow");
  vi.stubEnv("GIT_CONFIG_VALUE_1", "always");
  for (const type of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${type}_NAME`, "Test");
    vi.stubEnv(`GIT_${type}_EMAIL`, "test@example.test");
  }
  try {
    const { checkRepository, runAssignment } = await import("./workflow.js");
    // The downloaded helper runs outside a Git checkout, even on first launch.
    await checkRepository(repository, true, directory);
    expect(git("--git-dir", fixture, "for-each-ref", "--format=%(refname)", "refs/heads")).toBe("refs/heads/main");
    vi.stubEnv("AGENT_ROOM_APPROVED_REPOSITORY", repository);
    await expect(checkRepository("https://github.com/team/other.git", false, directory)).rejects.toThrow("differs from the one approved");
    const assignment: Assignment = {
      type: "task.assigned", commandId: "cd83b1ef-9e52-4f55-af3e-57207cad4838",
      task: {
        id: "38354326-18df-4a9c-bbd1-80cc2da2365b", title: "Implement feature", description: "Test change",
        targetDeviceId: "890d9169-24dc-4d2a-b51e-140c8f4db128", targetSessionId: "local", repository, branch,
      },
    };
    let reportingFailed = false;
    const request = vi.fn(async (_path?: string, body?: object) => {
      if (body && "status" in body && body.status === "review" && !reportingFailed) {
        reportingFailed = true;
        throw new Error("room server unavailable");
      }
      return { messages: [] };
    });

    await expect(runAssignment(assignment, adapter, request, {
      get: () => undefined,
      save: async () => { throw new Error("disk unavailable"); },
    })).rejects.toThrow("disk unavailable");
    expect(git("--git-dir", fixture, "for-each-ref", "--format=%(refname)", ref)).toBe("");

    const inbox = join(directory, "inbox.json");
    const initial = new ReceiptStore(inbox);
    await expect(runAssignment(assignment, adapter, request, initial)).rejects.toThrow("room server unavailable");
    const commit = git("--git-dir", fixture, "rev-parse", ref);
    const saved = initial.get(assignment.commandId);
    expect(saved?.commit).toBe(commit);
    if (!saved?.directory) throw new Error("Missing saved worktree");
    await rm(saved.directory, { recursive: true, force: true });

    const restarted = new ReceiptStore(inbox);
    await restarted.load();
    await runAssignment(assignment, adapter, request, restarted);
    expect(request).toHaveBeenLastCalledWith(`/tasks/${assignment.task.id}/progress`,
      expect.objectContaining({ status: "review", commit, commandId: assignment.commandId }));
    expect((await readFile(log, "utf8")).trim().split("\n")).toHaveLength(2);
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);
