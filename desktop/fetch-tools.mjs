import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const root = fileURLToPath(new URL("./dist/", import.meta.url));
const [platform = process.platform, arch = process.arch] = process.argv.slice(2);
if (!["darwin", "win32"].includes(platform) || !["arm64", "x64"].includes(arch)) {
  throw new Error("Usage: node desktop/fetch-tools.mjs <darwin|win32> <arm64|x64>");
}
const target = `${platform}-${arch}`;
const staging = join(root, "vendor-cache", target);
const output = join(root, "vendor", target);
const toolset = join(staging, "tools");
const windows = platform === "win32";
const upstreamCodex = "0.172.0";
const upstreamGitHub = "2.106.0";
const upstreamGit = "2.53.0";
const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:/Windows", "System32", "tar.exe") : "tar";

await rm(staging, { recursive: true, force: true });
await mkdir(toolset, { recursive: true });

async function json(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Fetching dependency metadata failed with HTTP ${response.status}`);
  return response.json();
}

async function unpack(url, file, dir, algorithm, expected, encoding) {
  if (!expected) throw new Error(`No upstream checksum for ${file}`);
  const archive = join(staging, file);
  const response = await fetch(url, { signal: AbortSignal.timeout(240_000) });
  if (!response.ok || !response.body) throw new Error(`Downloading ${file} failed with HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(archive));
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(archive)) hash.update(chunk);
  if (hash.digest(encoding) !== expected) throw new Error(`Upstream checksum mismatch for ${file}`);
  await mkdir(dir, { recursive: true });
  execFileSync(tar, ["-xf", archive, "-C", dir], { stdio: "inherit" });
}

async function releaseAsset(repository, version, name, destination) {
  const release = await json(`https://api.github.com/repos/${repository}/releases/tags/${version}`);
  const asset = release.assets.find((entry) => entry.name === name);
  if (!asset?.digest?.startsWith("sha256:")) throw new Error(`Missing checksum for ${name}`);
  await unpack(asset.browser_download_url, name, destination, "sha256", asset.digest.slice(7), "hex");
}

async function prepareCodex() {
  const version = `${upstreamCodex}-${target}`;
  const { dist } = await json(`https://registry.npmjs.org/@openai%2fcodex/${version}`);
  const extracted = join(staging, "codex-package");
  if (!dist.integrity?.startsWith("sha512-")) throw new Error("Unexpected Codex package checksum");
  await unpack(dist.tarball, "codex.tgz", extracted, "sha512", dist.integrity.slice(7), "base64");
  const pkg = join(extracted, "package");
  const [triple] = await readdir(join(pkg, "vendor"));
  const destination = join(toolset, "codex");
  await cp(join(pkg, "vendor", triple), destination, { recursive: true, verbatimSymlinks: true });
  for (const name of await readdir(pkg)) {
    if (/^(license|notice)/i.test(name)) await cp(join(pkg, name), join(destination, name));
  }
}

async function prepareGitHub() {
  const releaseName = `gh_${upstreamGitHub}_${windows ? "windows" : "macOS"}_${arch === "x64" ? "amd64" : "arm64"}`;
  const extracted = join(staging, "github");
  const destination = join(toolset, "github");
  await releaseAsset("cli/cli", `v${upstreamGitHub}`, `${releaseName}.zip`, extracted);
  const pkg = windows ? extracted : join(extracted, releaseName);
  const executable = windows ? "gh.exe" : "gh";
  await mkdir(destination);
  await cp(join(pkg, "bin", executable), join(destination, executable));
  for (const name of await readdir(pkg)) {
    if (/^(license|notice)/i.test(name)) await cp(join(pkg, name), join(destination, name));
  }
}

await Promise.all([
  prepareCodex(),
  prepareGitHub(),
  ...(windows ? [releaseAsset("git-for-windows/git", `v${upstreamGit}.windows.1`,
    `MinGit-${upstreamGit}-${arch === "x64" ? "64-bit" : "arm64"}.zip`, join(toolset, "git"))] : []),
]);
await rm(output, { recursive: true, force: true });
await mkdir(join(root, "vendor"), { recursive: true });
await cp(toolset, output, { recursive: true, verbatimSymlinks: true });
console.log(`Verified and staged tools for ${target} under desktop/dist/vendor`);
