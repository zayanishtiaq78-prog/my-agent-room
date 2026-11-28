import { execFile } from "node:child_process";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export function accountEnvironment(env, binaries, platform = process.platform) {
  const pathKey = Object.keys(env).find((name) => name.toLowerCase() === "path") ?? "PATH";
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) =>
    !key.toUpperCase().startsWith("AGENT_ROOM_") && !["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"].includes(key.toUpperCase())));
  return { ...clean, [pathKey]: [...binaries, clean[pathKey]].filter(Boolean).join(platform === "win32" ? ";" : delimiter) };
}

export function gitEnvironment(env, identity) {
  const repoOverrides = new Set(["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_CONFIG_PARAMETERS"]);
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) =>
    !repoOverrides.has(key.toUpperCase()) && !/^GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)$/i.test(key)));
  return {
    ...clean,
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: "credential.https://github.com.helper",
    GIT_CONFIG_VALUE_1: "!gh auth git-credential",
    GIT_AUTHOR_NAME: identity.login,
    GIT_COMMITTER_NAME: identity.login,
    GIT_AUTHOR_EMAIL: `${identity.id}+${identity.login}@users.noreply.github.com`,
    GIT_COMMITTER_EMAIL: `${identity.id}+${identity.login}@users.noreply.github.com`,
    GIT_TERMINAL_PROMPT: "0",
  };
}

export function toolsFor(resources, platform = process.platform) {
  const windows = platform === "win32";
  const codex = join(resources, "tools", "codex", "bin", windows ? "codex.exe" : "codex");
  const gh = join(resources, "tools", "github", windows ? "gh.exe" : "gh");
  return {
    codex, gh,
    path: [join(resources, "tools", "github"), ...(windows ? [join(resources, "tools", "git", "cmd")] : [])],
  };
}

export async function githubIdentity(gh, env) {
  const { stdout } = await run(gh, ["api", "--hostname", "github.com", "user", "--jq", "{login,id}"], {
    env, timeout: 10_000, windowsHide: true,
  });
  const identity = JSON.parse(stdout);
  if (!/^[a-z\d][a-z\d-]{0,38}$/i.test(identity.login) || !Number.isSafeInteger(identity.id) || identity.id <= 0) {
    throw new Error("GitHub returned an invalid profile.");
  }
  return identity;
}

export function deviceCode(output) {
  return output.match(/(?:^|[^A-Z\d])([A-Z\d]{4}-[A-Z\d]{4})(?:$|[^A-Z\d])/m)?.[1];
}
