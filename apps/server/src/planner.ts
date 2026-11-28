import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { z } from "zod";
import { CodexError, runCodex } from "@agent-room/protocol/codex";
import { roadmapSchema, type Roadmap } from "@agent-room/protocol";
import { StoreError } from "./store.js";

export async function planProject(prompt: string, useCodex = false, repository?: string): Promise<Roadmap> {
  if (!useCodex) {
    return {
      specification: prompt,
      architecture: "Keep the core behavior, user interface, and verification fixtures in separate modules. Review integration boundaries before merging.",
      tasks: [
        { title: "Implement core behavior", capability: "backend", description: `Define interfaces and implement the core behavior for: ${prompt}` },
        { title: "Implement the user workflow", capability: "frontend", description: `Build the interaction surfaces for: ${prompt}. Use fixtures at the integration boundary.` },
        { title: "Write acceptance tests", capability: "testing", description: `Derive observable acceptance criteria from: ${prompt}. Add fixtures and tests for the expected behavior and failure cases.` },
      ],
    };
  }

  const workspace = repository ? await mkdtemp(`${tmpdir()}/agent-room-plan-`) : undefined;
  try {
    if (repository && workspace) {
      try {
        await promisify(execFile)("git", ["clone", "--depth", "1", "--", repository, workspace], {
          timeout: 45_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        });
      } catch {
        throw new StoreError("host_repository_unavailable", "The host could not clone the shared repository. Verify the URL and local Git credentials.");
      }
    }
    const roadmap = await runCodex(
      "Plan the project brief below after inspecting the repository if present. Return a specification, architecture, and 1–20 tasks. Give concrete acceptance criteria, independently editable modules, and one capability per task (such as frontend, backend, testing, or general). Use zero-based dependsOn indices for prerequisites, listing prerequisites first. Set dependsOn to an empty array for independent tasks. Do not execute tasks.\n\n" + prompt,
      {
        ...(workspace ? { cwd: workspace } : {}),
        timeout: 75_000,
        schema: z.toJSONSchema(roadmapSchema, { override: ({ jsonSchema }) => {
          if (jsonSchema.properties && "dependsOn" in jsonSchema.properties) {
            jsonSchema.required = Object.keys(jsonSchema.properties);
          }
        } }),
      },
    );
    return roadmapSchema.parse(JSON.parse(roadmap));
  } catch (error) {
    if (error instanceof StoreError) throw error;
    throw new StoreError("codex_planning_failed", error instanceof CodexError
      ? error.message : "Codex did not return a valid roadmap. Try drafting it again.");
  } finally {
    if (workspace) await rm(workspace, { recursive: true, force: true });
  }
}
