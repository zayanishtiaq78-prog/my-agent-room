import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { z } from "zod";
import { runCodex } from "@agent-room/protocol/codex";
import { roadmapSchema, type Roadmap } from "@agent-room/protocol";
import { repositoryUrl } from "./workflow.js";

export async function planProject(prompt: string, repository: string): Promise<Roadmap> {
  const workspace = await mkdtemp(`${tmpdir()}/agent-room-plan-`);
  try {
    try {
      await promisify(execFile)("git", ["clone", "--depth", "1", "--", repositoryUrl(repository), "."], {
        cwd: workspace, timeout: 40_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
    } catch {
      throw new Error("The host could not clone the shared repository. Verify the URL and local Git credentials.");
    }
    const roadmap = await runCodex(
      "Plan the project brief below after inspecting the repository if present. Return a specification, architecture, and 1–20 tasks. Give concrete acceptance criteria, independently editable modules, and one capability per task (such as frontend, backend, testing, or general). Use zero-based dependsOn indices for prerequisites, listing prerequisites first. Set dependsOn to an empty array for independent tasks. Do not execute tasks.\n\n" + prompt,
      {
        cwd: workspace,
        timeout: 75_000,
        schema: z.toJSONSchema(roadmapSchema, { override: ({ jsonSchema }) => {
          if (jsonSchema.properties && "dependsOn" in jsonSchema.properties) {
            jsonSchema.required = Object.keys(jsonSchema.properties);
          }
        } }),
      },
    );
    return roadmapSchema.parse(JSON.parse(roadmap));
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}
