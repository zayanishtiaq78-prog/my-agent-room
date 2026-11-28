import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export class CodexError extends Error {
  readonly quota: boolean;

  constructor(message: string, quota = false) {
    super(message);
    this.quota = quota;
  }
}

function invoke(args: string[], cwd: string, timeout: number, input?: string, signal?: AbortSignal) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith("AGENT_ROOM_") && !["OPENAI_API_KEY", "CODEX_API_KEY", "GH_TOKEN", "GITHUB_TOKEN"].includes(key)));
  return new Promise<{ stdout: string; stderr: string; error: Error | null }>((resolve) => {
    const child = execFile(process.env.AGENT_ROOM_CODEX_BIN ?? "codex", args, {
      cwd, env, timeout, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024,
      ...(signal ? { signal } : {}),
    }, (error, stdout, stderr) => resolve({ error, stdout, stderr }));
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

export async function checkCodex() {
  const result = await invoke(["login", "status"], tmpdir(), 5000);
  if (result.error) throw new CodexError("Codex is unavailable or signed out. Install the Codex CLI and run codex login on this computer.");
}

export async function runCodex(prompt: string, options: {
  cwd?: string; write?: boolean; schema?: object; timeout?: number; signal?: AbortSignal;
} = {}) {
  const scratch = await mkdtemp(join(tmpdir(), "agent-room-codex-"));
  try {
    const output = join(scratch, "output.txt");
    const args = [
      "--ask-for-approval", "never", "exec", "--ephemeral", "--json",
      "--sandbox", options.write ? "workspace-write" : "read-only",
      "-c", "sandbox_workspace_write.network_access=false",
      "--output-last-message", output,
    ];
    if (!options.cwd) args.push("--skip-git-repo-check");
    if (options.schema) {
      const path = join(scratch, "schema.json");
      await writeFile(path, JSON.stringify(options.schema));
      args.push("--output-schema", path);
    }
    const { error, stderr, stdout } = await invoke([...args, "-"], options.cwd ?? scratch, options.timeout ?? 120_000, prompt, options.signal);
    if (error) {
      const failures = stdout.split("\n").flatMap((line) => {
        try {
          const event = JSON.parse(line);
          return event.type === "turn.failed" ? [event.error?.message ?? ""] : event.type === "error" ? [event.message ?? ""] : [];
        } catch { return []; }
      }).join("\n");
      if (/usage limit|quota exceeded|insufficient.quota|context (?:window|length) exceeded/i.test(failures + "\n" + stderr)) {
        throw new CodexError("Codex reported a usage or context limit.", true);
      }
      throw new CodexError("Codex could not complete this run. Check local authentication, sandbox support, and the participant’s Codex session logs.");
    }
    const result = (await readFile(output, "utf8").catch(() => "")).trim();
    if (!result) throw new CodexError("Codex returned no final message.");
    return result;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function probeCodex() {
  await checkCodex();
  const reply = await runCodex("Reply READY. Do not use any tools.", { timeout: 15_000 });
  if (reply !== "READY") throw new CodexError("Codex did not return the expected readiness response.");
}
