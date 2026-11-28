import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [platform = process.platform, arch = process.arch] = process.argv.slice(2);
assert.equal(platform, process.platform, "Run the smoke check on the target operating system");
assert.equal(arch, process.arch, "Run the smoke check on the target architecture");
assert.ok(platform === "darwin" || platform === "win32");
const target = `${platform}-${arch}`;
const bundle = fileURLToPath(new URL(`./dist/staging/${target}/package/Agent Room-${target}/`, import.meta.url));
const windows = platform === "win32";
const resources = join(bundle, windows ? "resources" : "Agent Room.app/Contents/Resources");
const app = join(bundle, windows ? "Agent Room.exe" : "Agent Room.app/Contents/MacOS/Agent Room");
for (const worker of ["worker.mjs", "reviewer.mjs"]) {
  assert.ok((await stat(join(resources, "workers", worker))).isFile());
}
assert.equal(execFileSync(app, ["-e", "process.stdout.write('ready')"], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8", timeout: 15_000, windowsHide: true,
}), "ready");
for (const [tool, args] of [
  [join(resources, "tools/codex/bin", windows ? "codex.exe" : "codex"), ["--version"]],
  [join(resources, "tools/github", windows ? "gh.exe" : "gh"), ["--version"]],
  ...(windows ? [[join(resources, "tools/git/cmd/git.exe"), ["--version"]]] : []),
]) {
  assert.ok(execFileSync(tool, args, { timeout: 15_000, windowsHide: true }).length);
}
console.log(`Packaged runtime and tools started on ${target}`);
