import { packager } from "@electron/packager";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { cp, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const [platform = process.platform, arch = process.arch, vendor] = process.argv.slice(2);
if (!["darwin", "win32"].includes(platform) || !["arm64", "x64"].includes(arch) || !vendor) {
  throw new Error("Usage: node desktop/build.mjs <darwin|win32> <arm64|x64> <vendor directory>");
}

const tools = resolve(vendor);
const required = platform === "win32"
  ? ["codex/bin/codex.exe", "github/gh.exe", "git/cmd/git.exe"]
  : ["codex/bin/codex", "github/gh"];
for (const file of required) {
  if (!(await stat(join(tools, file)).catch(() => null))?.isFile()) throw new Error(`Missing vendored file: ${file}`);
}

const platformLabel = platform === "win32" ? "win" : "mac";
const dist = join(root, "desktop", "dist");
const staging = join(dist, "staging", `${platform}-${arch}`);
const application = join(staging, "app");
const workers = join(staging, "workers");
const runtimeTools = join(staging, "tools");
const output = join(staging, "package");
await rm(staging, { recursive: true, force: true });
await Promise.all([mkdir(application, { recursive: true }), mkdir(workers, { recursive: true })]);
await cp(tools, runtimeTools, { recursive: true, verbatimSymlinks: true });
for (const file of ["index.html", "style.css", "renderer.js", "preload.cjs"]) {
  await cp(join(root, "desktop", "src", file), join(application, file));
}
await writeFile(join(application, "package.json"), JSON.stringify({
  name: "agent-room-helper", version: "0.1.0", main: "main.mjs", type: "module",
  description: "Local Codex connector for Agent Room",
}));

const options = {
  absWorkingDir: root, bundle: true, platform: "node", format: "esm", target: "node24",
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
};
await Promise.all([
  build({ ...options, entryPoints: ["desktop/src/main.mjs"], external: ["electron"], outfile: join(application, "main.mjs") }),
  ...[["index", "worker"], ["reviewer", "reviewer"]].map(([entry, name]) => build({
    ...options, entryPoints: [`apps/node/src/${entry}.ts`], outfile: join(workers, `${name}.mjs`),
  })),
]);

const [bundled] = await packager({
  dir: application, name: "Agent Room", platform, arch, electronVersion: "45.5.0",
  out: output, tmpdir: join(staging, "electron-temp"), appBundleId: "com.agentroom.helper", protocols: [{ name: "Agent Room", schemes: ["agentroom"] }],
  extraResource: [workers, runtimeTools],
});
if (!bundled) throw new Error("Desktop bundle not found.");
const name = `Agent-Room-${platformLabel}-${arch}.zip`;
const archive = join(staging, name);
if (platform === "darwin" && process.platform === "darwin") {
  execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent",
    join(bundled, "Agent Room.app"), archive], { stdio: "inherit" });
} else {
  execFileSync("tar", ["-a", "-cf", archive, "-C", dirname(bundled), basename(bundled)], { stdio: "inherit" });
}
await rename(archive, join(dist, name));
console.log(`Built ${name} in desktop/dist`);
