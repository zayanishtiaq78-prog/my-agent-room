import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { mkdir } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { checkCodex, probeCodex } from "../../packages/protocol/src/codex.ts";
import { checkRepository } from "../../apps/node/src/workflow.ts";
import { accountEnvironment, deviceCode, gitEnvironment, githubIdentity, toolsFor } from "./accounts.mjs";
import { connectApprovedRoom, githubRepository, parseLaunchLink, setupRequest } from "./setup.mjs";

const run = promisify(execFile);
const resources = process.resourcesPath;
const tools = toolsFor(resources);
const env = accountEnvironment(process.env, tools.path);
process.env.AGENT_ROOM_CODEX_BIN = tools.codex;
const page = new URL("./index.html", import.meta.url);
const connections = new Map();
const signIns = new Map();
let window;
let pending;
let generation = 0;
let refreshGeneration = 0;
let connecting = false;
let quitting = false;
let identity;
let codexReady = false;
let gitReady = false;
let status = "Finish local setup, then open an agent from your room.";
let roomState = "Waiting for a room link";
let githubCode;
let queuedLink;
let activeKey;

function broadcast() {
  if (!window || window.isDestroyed() || window.webContents.isLoading()) return;
  window.webContents.send("helper:state", {
    codexReady, github: identity?.login, gitReady, canInstallGit: process.platform === "darwin", status, roomState,
    room: pending ? { origin: pending.setup.server, repository: pending.repository, contributor: pending.contributor } : null,
    busy: connecting, signingIn: [...signIns.keys()], githubCode,
  });
}

async function refresh() {
  const sequence = ++refreshGeneration;
  const [codex, github, git] = await Promise.allSettled([
    checkCodex(), githubIdentity(tools.gh, env),
    process.platform === "darwin"
      ? run("/usr/bin/xcode-select", ["-p"], { timeout: 3000 }).then(() => run("/usr/bin/git", ["--version"], { timeout: 5000 }))
      : run(join(resources, "tools", "git", "cmd", "git.exe"), ["--version"], { timeout: 5000, windowsHide: true }),
  ]);
  if (sequence !== refreshGeneration || quitting) return;
  codexReady = codex.status === "fulfilled";
  identity = github.status === "fulfilled" ? github.value : undefined;
  gitReady = git.status === "fulfilled";
  broadcast();
}

async function openLink(link) {
  if (connecting || quitting) return;
  const current = ++generation;
  pending = undefined;
  roomState = "Checking room link…";
  broadcast();
  try {
    const setup = parseLaunchLink(link);
    const details = await setupRequest(setup, "inspect");
    const repository = githubRepository(details.repository);
    if (current !== generation) return;
    pending = { setup, repository, contributor: details.contributor === true };
    roomState = "Waiting for your approval";
    status = "Confirm this is the room and repository you want to work on.";
  } catch (error) {
    if (current !== generation) return;
    roomState = "Room link unavailable";
    status = error instanceof Error ? error.message.slice(0, 240) : "Open a fresh launch link from your room.";
  }
  broadcast();
}

function received(args) {
  const link = args.find((arg) => arg.startsWith("agentroom:"));
  if (!link) return;
  if (!app.isReady() || !window) queuedLink = link;
  else void openLink(link);
}

function createWindow() {
  window = new BrowserWindow({
    width: 590, height: 620, minWidth: 400, minHeight: 480, title: "Agent Room",
    webPreferences: {
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      preload: fileURLToPath(new URL("./preload.cjs", import.meta.url)),
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.on("focus", () => void refresh());
  window.on("close", (event) => {
    if (connections.size && !quitting) { event.preventDefault(); window.hide(); }
  });
  window.webContents.once("did-finish-load", () => {
    broadcast();
    if (queuedLink) {
      const link = queuedLink;
      queuedLink = undefined;
      void openLink(link);
    }
  });
  void window.loadURL(page.href);
}

function showWindow() {
  if (!window || window.isDestroyed()) createWindow();
  window.show();
  window.focus();
}

function localAction(name, handler) {
  ipcMain.handle(`helper:${name}`, async (event) => {
    if (event.sender !== window?.webContents || event.senderFrame?.url !== page.href) return;
    try { await handler(); } catch {
      status = "This action couldn’t finish. Check your connection and try again.";
      broadcast();
    }
  });
}

function startSignIn(provider) {
  if (signIns.has(provider) || connecting) return;
  const github = provider === "github";
  const executable = github ? tools.gh : tools.codex;
  const args = github ? ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web", "--skip-ssh-key"] : ["login"];
  const child = spawn(executable, args, {
    env: { ...env, ...(github ? { GH_PROMPT_DISABLED: "1" } : {}) }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  signIns.set(provider, child);
  if (github) githubCode = undefined;
  status = github ? "Finish signing in to GitHub in your browser." : "Finish signing in to Codex in your browser.";
  broadcast();
  let output = "";
  function collect(chunk) {
    if (!github) return;
    output = (output + chunk.toString()).slice(-4096);
    const code = deviceCode(output);
    if (code && githubCode !== code) {
      githubCode = code;
      broadcast();
    }
  }
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  child.stdin.on("error", () => undefined);
  child.stdin.end(github ? "\n" : undefined);
  const timer = setTimeout(() => child.kill(), 10 * 60_000);
  const finish = async (success) => {
    if (!signIns.delete(provider)) return;
    clearTimeout(timer);
    if (github) githubCode = undefined;
    status = success ? "Sign-in finished. Checking account status…" : "Sign-in did not finish. Try again.";
    await refresh();
  };
  child.once("error", () => void finish(false));
  child.once("exit", (code) => void finish(code === 0));
}

async function launch(account, credentials) {
  const key = JSON.stringify([account.server, account.roomId, account.deviceId]);
  if (connections.has(key)) { activeKey = key; return; }
  const role = account.deviceId ? "worker" : "reviewer";
  const state = join(app.getPath("userData"), "rooms", account.roomId);
  const child = spawn(process.execPath, [join(resources, "workers", `${role}.mjs`)], {
    cwd: app.getPath("userData"), windowsHide: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: {
      ...credentials,
      ELECTRON_RUN_AS_NODE: "1",
      AGENT_ROOM_CODEX_BIN: tools.codex,
      AGENT_ROOM_SERVER: account.server,
      AGENT_ROOM_APPROVED_REPOSITORY: account.repository,
      AGENT_ROOM_ID: account.roomId,
      ...(account.deviceId ? {
        AGENT_ROOM_DEVICE_ID: account.deviceId,
        AGENT_ROOM_DEVICE_TOKEN: account.token,
        AGENT_ROOM_INBOX: join(state, `inbox-${account.deviceId}.json`),
      } : { AGENT_ROOM_OWNER_TOKEN: account.token }),
    },
  });
  connections.set(key, child);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error("Connector checks timed out. Open a fresh room link and retry.")), 60_000);
      const onMessage = (message) => {
        if (message?.type === "agent-room.ready") finish();
        if (message?.type === "agent-room.start-error") finish(new Error(message.message));
      };
      const onExit = () => finish(new Error("The connector closed before it was ready."));
      function finish(error) {
        clearTimeout(timer);
        child.off("message", onMessage);
        child.off("error", finish);
        child.off("exit", onExit);
        if (error) reject(error);
        else resolve();
      }
      child.on("message", onMessage);
      child.once("error", finish);
      child.once("exit", onExit);
    });
  } catch (error) {
    connections.delete(key);
    child.kill();
    throw error;
  }
  activeKey = key;
  child.once("exit", () => {
    connections.delete(key);
    if (activeKey !== key) return;
    activeKey = undefined;
    roomState = "Disconnected";
    status = "Open your room’s launch link to reconnect.";
    broadcast();
  });
}

localAction("refresh", refresh);
localAction("codex", () => startSignIn("codex"));
localAction("github", () => startSignIn("github"));
localAction("github-browser", () => shell.openExternal("https://github.com/login/device"));
localAction("git", async () => {
  if (process.platform !== "darwin" || gitReady) return;
  status = "Approve Apple’s Command Line Tools Installer, then select Refresh checks.";
  broadcast();
  await run("/usr/bin/xcode-select", ["--install"], { timeout: 10_000 }).catch(() => undefined);
});
localAction("connect", async () => {
  if (!pending || connecting || !identity || !codexReady || !gitReady || signIns.size) return;
  const room = pending;
  const credentials = gitEnvironment(env, identity);
  connecting = true;
  roomState = "Connecting…";
  status = "Checking Codex and access to this repository.";
  broadcast();
  try {
    await connectApprovedRoom(room.setup, {
      repository: room.repository,
      preflight: async () => {
        await probeCodex();
        await checkRepository(room.repository, room.contributor, app.getPath("userData"), credentials);
      },
      redeem: (setup) => setupRequest(setup, "redeem"),
      connect: (account) => launch(account, credentials),
    });
    pending = undefined;
    roomState = "Ready";
    status = "Your local agent is connected. Return to your room.";
  } catch (error) {
    roomState = "Connection needs attention";
    status = error instanceof Error ? error.message.slice(0, 240) : "Retry here or refresh the launch link in your room.";
  } finally {
    connecting = false;
    broadcast();
  }
});
localAction("quit", async () => {
  const { response } = await dialog.showMessageBox(window, {
    type: "question", message: "Quit Agent Room and disconnect its local agents?",
    buttons: ["Keep running", "Quit"], defaultId: 0, cancelId: 0,
  });
  if (response === 1) app.quit();
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("open-url", (event, link) => {
    event.preventDefault();
    if (app.isReady()) showWindow();
    received([link]);
  });
  app.on("second-instance", (_, args) => { if (app.isReady()) showWindow(); received(args); });
  app.on("activate", showWindow);
  app.on("window-all-closed", () => { if (process.platform !== "darwin" && !connections.size) app.quit(); });
  app.on("before-quit", () => {
    quitting = true;
    for (const child of [...connections.values(), ...signIns.values()]) child.kill();
  });
  app.whenReady().then(async () => {
    await mkdir(app.getPath("userData"), { recursive: true });
    if (process.platform === "win32" && !app.setAsDefaultProtocolClient("agentroom")) {
      status = "Windows couldn’t register the launch link. Open Agent Room again after extracting the full download.";
    }
    received(process.argv);
    showWindow();
    void refresh();
  });
}
