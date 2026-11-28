import { isTemporaryRoomError, requestRoomJson } from "/room-http.mjs";

const $ = (selector) => document.querySelector(selector);
const dialog = $("#room-dialog");
const invite = new URLSearchParams(location.hash.slice(1));
const storageKey = "agent-room-workspace";
let auth;
try { auth = JSON.parse(sessionStorage.getItem(storageKey)); } catch { auth = null; }
let snapshot;
let waitingForInvite = false;
let refreshing = false;
let retryAllowed = true;
let openSetupWhenReady = false;
let lastFeed = "";
let lastRoadmap = "";
let agentPage = 0;
let setup;
let setupRequest;
let agentWasReady = false;
let noticeTimer;
const statuses = {
  waiting_for_agent: "Waiting for another device", cancelled: "Cancelled", assigned: "Assigned", acknowledged: "Received", coding: "Coding", testing: "Running tests",
  blocked: "Troubleshooting", review: "In review", approved: "Approved",
};

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function request(path, body, credentials) {
  const headers = {};
  if (body) headers["content-type"] = "application/json";
  if (credentials) headers.authorization = `Bearer ${credentials.token}`;
  if (credentials?.deviceId) headers["x-agent-device"] = credentials.deviceId;
  return requestRoomJson(path, {
    headers, signal: AbortSignal.timeout(body ? 135_000 : 10_000),
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
  });
}

const roomPath = (path = "") => `/api/rooms/${encodeURIComponent(auth.roomId)}${path}`;

function notify(message) {
  $("#notice").textContent = message;
  $("#notice").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $("#notice").hidden = true; }, 5500);
}

async function act(callback, button) {
  if (button) button.disabled = true;
  try { await callback(); } catch (error) { notify(error.message); }
  finally { if (button) button.disabled = false; }
}

function saveSession(credentials) {
  sessionStorage.setItem(storageKey, JSON.stringify(credentials));
  auth = credentials;
  snapshot = undefined;
  agentPage = 0;
  agentWasReady = false;
  setup = undefined;
  retryAllowed = true;
  waitingForInvite = false;
  $("#restore-problem").hidden = $("#retry-room").hidden = true;
  for (const selector of ["#start-local-agent", "#main-connector", "#lobby-connector"]) $(selector).removeAttribute("href");
}

function showSnapshot(data) {
  if (!data.lobby) throw new Error("Create a new room to use the team lobby");
  snapshot = data;
  retryAllowed = true;
  $("#restore-problem").hidden = $("#retry-room").hidden = true;
  if (invite.get("room") === auth.roomId) history.replaceState({}, "", location.pathname);
  render();
  if (openSetupWhenReady) {
    openSetupWhenReady = false;
    showConnector();
  }
}

async function connect(credentials) {
  const data = await request(`/api/rooms/${encodeURIComponent(credentials.roomId)}`, undefined, credentials);
  if (!data.lobby) throw new Error("Create a new room to use the team lobby");
  openSetupWhenReady = false;
  saveSession(credentials);
  showSnapshot(data);
}

async function refresh() {
  const current = auth;
  if (!current) return;
  const data = await request(roomPath(), undefined, current);
  if (current !== auth) return;
  showSnapshot(data);
}

async function restoreRoom(force = false) {
  if (!auth || waitingForInvite || refreshing || (!retryAllowed && !force)) return;
  const current = auth;
  refreshing = true;
  try {
    await refresh();
  } catch (error) {
    if (current !== auth) return;
    retryAllowed = isTemporaryRoomError(error);
    const message = error.message + (retryAllowed ? " Retrying automatically." : " Your saved room credentials were kept.");
    $("#retry-room").hidden = false;
    if (snapshot) {
      $("#connection").textContent = error.kind === "network" || error.kind === "timeout"
        ? "Connection interrupted" : error.kind === "http" ? `Room error · HTTP ${error.status}` : "Room response error";
      setChatReadOnly(message);
    } else {
      $("#restore-problem").textContent = message;
      $("#restore-problem").hidden = $("#retry-room").hidden = false;
    }
  } finally {
    refreshing = false;
  }
}

async function connectNewSession(credentials) {
  // An issued token is already authenticated. Store it before a follow-up read can fail.
  saveSession(credentials);
  openSetupWhenReady = true;
  if (dialog.open) dialog.close();
  render();
  await restoreRoom(true);
}

function tile(name, role, owner, status, work, activity) {
  const card = element("article", "", "tile");
  if (["Planning", "Coding", "Running tests", "Reviewing"].includes(status)) card.classList.add("active");
  const avatar = element("span", name.slice(0, 2).toUpperCase(), "avatar");
  avatar.setAttribute("aria-hidden", "true");
  const details = element("div");
  details.append(element("h3", name), element("p", `${role} · ${owner}`, "meta"));
  if (work) details.append(element("code", work));
  if (activity) details.append(element("p", activity, "meta agent-activity"));
  card.append(element("span", status, "status"), avatar, details);
  return card;
}

function setChatReadOnly(message) {
  $("#chat-controls").disabled = Boolean(message);
  const notice = $("#call-readonly");
  notice.hidden = !message;
  if (notice.textContent !== message) notice.textContent = message;
}

function render() {
  $("#landing").hidden = Boolean(snapshot);
  $("#connection").hidden = !snapshot;
  $("#lobby").hidden = $("#call").hidden = true;
  if (!snapshot) return;
  const { goal, ownerName, devices, tasks, roadmap, execution, messages } = snapshot;
  const host = !auth.deviceId;
  const ready = (device) => device.status === "online" && device.workerReady;
  const ownDevice = devices.find((device) => device.id === auth.deviceId);
  const localReady = host ? snapshot.mainAgentReady : Boolean(ownDevice && ready(ownDevice));
  if (localReady && !agentWasReady) {
    setup = undefined;
    for (const selector of ["#start-local-agent", "#main-connector", "#lobby-connector"]) $(selector).removeAttribute("href");
    if (dialog.open && !$("#connection-details").hidden) dialog.close();
  }
  agentWasReady = localReady;
  if (!localReady && !setupRequest && (!setup || setup.expires <= Date.now())) void prepareSetup().catch(() => undefined);
  const canEnter = snapshot.callStartedAt && (host || ownDevice?.joinedCall);
  const reconnecting = Boolean(canEnter && !host && !ready(ownDevice));
  $("#connection").textContent = reconnecting ? "Reconnecting · Read-only"
    : canEnter ? (host ? "Live · Host" : "Live · Contributor") : "Room lobby";
  setChatReadOnly(reconnecting ? "Your local agent is reconnecting. You can still follow the call." : "");
  $("#invite").hidden = !host;
  $("#copy-owner").hidden = !host;
  $("#open-room").textContent = host ? "Room access" : "Local connector";
  if (!canEnter) {
    $("#lobby").hidden = false;
    $("#lobby-title").textContent = goal;
    $("#lobby-repository").href = snapshot.repository;
    const readyCount = devices.filter(ready).length;
    const canStart = snapshot.mainAgentReady && devices.length > 0 && readyCount === devices.length;
    const lobbyStatus = devices.length ? `${readyCount} of ${devices.length} local agents ready` : "Invite a teammate to get started.";
    $("#lobby-status").textContent = lobbyStatus;
    $("#start-call").hidden = $("#lobby-invite").hidden = !host;
    $("#start-call").disabled = !canStart;
    $("#lobby-connector").hidden = host;
    $("#main-connector").hidden = !host || snapshot.mainAgentReady;
    const rows = [element("li", `${ownerName} · Main agent · ${snapshot.mainAgentReady ? "Ready" : "Waiting for connector"}`)];
    for (const device of devices) {
      const row = element("li", `${device.ownerName} · ${device.sessions.map((session) => session.name).join(", ")} · ${ready(device) ? "Ready" : "Waiting for connector"}`);
      if (host && !snapshot.callStartedAt && !ready(device)) {
        const remove = element("button", "Remove");
        remove.addEventListener("click", () => act(async () => {
          await request(roomPath(`/devices/${device.id}/remove`), {}, auth);
          await refresh();
        }, remove));
        row.append(remove);
      }
      rows.push(row);
    }
    $("#lobby-agents").replaceChildren(...rows);
    return;
  }
  $("#call").hidden = false;
  $("#room-title").textContent = goal;
  $("#prompt-form").hidden = !host || tasks.some((task) => task.roadmapIndex !== undefined) || execution === "running";
  $("#execution").hidden = !roadmap || !host;
  $("#approve").disabled = execution === "running";
  $("#approve").textContent = execution === "paused" ? "Resume dispatch" : "Approve & run";
  $("#pause").disabled = execution !== "running";

  const card = tile("Orchestrator", "Main agent", ownerName,
    !snapshot.mainAgentReady ? "Offline" : tasks.some((task) => task.status === "review") ? "Reviewing" : execution === "running" ? "Coordinating" : "Ready");
  const taskByAgent = new Map();
  for (const task of [...tasks].reverse()) {
    if (["approved", "cancelled", "waiting_for_agent"].includes(task.status)) continue;
    const key = JSON.stringify([task.targetDeviceId, task.targetSessionId]);
    if (!taskByAgent.has(key)) taskByAgent.set(key, task);
  }
  const recent = new Map(messages.map((message) => [message.author, message.text]));
  const agents = devices.filter((entry) => ready(entry) || entry.joinedCall)
    .flatMap((device) => device.sessions.map((session) => ({ device, session })));
  const pageSize = 12;
  const pageCount = Math.max(1, Math.ceil(agents.length / pageSize));
  agentPage = Math.min(agentPage, pageCount - 1);
  const cards = agents.slice(agentPage * pageSize, (agentPage + 1) * pageSize).map(({ device, session }) => {
    const task = taskByAgent.get(JSON.stringify([device.id, session.id]));
    const status = device.exhaustedSessions?.includes(session.id) ? "Out of tokens"
      : device.status === "offline" ? (device.id === auth.deviceId ? "Reconnecting" : "Offline") : statuses[task?.status] ?? "Ready";
    return tile(session.name, session.role, device.ownerName, status,
      [task?.title, task?.file, task?.branch].filter(Boolean).join(" · "),
      recent.get(`${device.ownerName} · ${device.name}`)?.slice(0, 160));
  });
  $("#agents").replaceChildren(card, ...cards);
  $("#participant-count").textContent = `${agents.length + 1} ${agents.length ? "participants" : "participant"}`;
  $("#agent-pages").hidden = pageCount === 1;
  $("#agent-page").textContent = `Page ${agentPage + 1} of ${pageCount}`;
  $("#agent-previous").disabled = agentPage === 0;
  $("#agent-next").disabled = agentPage >= pageCount - 1;

  const roadmapKey = JSON.stringify([roadmap, tasks, host, execution]);
  if (roadmapKey !== lastRoadmap) {
    lastRoadmap = roadmapKey;
    const panel = $("#roadmap");
    panel.replaceChildren();
    if (roadmap) {
      panel.append(element("h3", `Roadmap · ${execution}`), element("p", roadmap.specification), element("p", roadmap.architecture));
      const list = element("ol");
      roadmap.tasks.forEach((entry, index) => {
        const task = tasks.find((item) => item.roadmapIndex === index);
        const item = element("li");
        item.append(element("strong", entry.title), element("p", `${entry.capability} · ${statuses[task?.status] ?? "Queued"}`, "meta"), element("p", entry.description));
        if (task?.status === "review" && host && auth) {
          item.append(element("code", task.commit));
          const form = element("form");
          const label = element("label", "Review feedback");
          const feedback = element("input");
          feedback.required = true;
          feedback.maxLength = 2000;
          label.append(feedback);
          form.append(label);
          for (const [decision, caption] of [["approve", "Approve commit"], ["revise", "Request changes"]]) {
            const button = element("button", caption);
            button.value = decision;
            form.append(button);
          }
          form.addEventListener("submit", (event) => {
            event.preventDefault();
            act(async () => {
              await request(roomPath(`/tasks/${task.id}/review`), {
                decision: event.submitter.value, feedback: feedback.value, commit: task.commit,
              }, auth);
              await refresh();
            }, event.submitter);
          });
          item.append(form);
        }
        if (entry.dependsOn?.length) {
          item.append(element("p", "Depends on " + entry.dependsOn.map((dependency) => roadmap.tasks[dependency].title).join(", "), "meta"));
        }
        if (host && task && !["approved", "cancelled"].includes(task.status)) {
          const cancel = element("button", "Cancel task");
          cancel.addEventListener("click", () => act(async () => {
            await request(roomPath(`/tasks/${task.id}/cancel`), {}, auth);
            await refresh();
          }, cancel));
          item.append(cancel);
        }
        if (task?.mergedAt) item.append(element("p", "Merged", "meta"));
        if (host && task?.status === "approved" && !task.mergedAt) {
          const merge = element("button", task.mergeAuthorized ? "Merge authorized" : "Authorize merge");
          merge.disabled = Boolean(task.mergeAuthorized);
          merge.addEventListener("click", () => act(async () => {
            await request(roomPath(`/tasks/${task.id}/merge`), { action: "authorize", commit: task.commit }, auth);
            await refresh();
          }, merge));
          item.append(merge);
        }
        list.append(item);
      });
      panel.append(list);
    }
  }

  const feed = $("#feed");
  const feedKey = JSON.stringify(messages.map((message) => message.id));
  if (feedKey !== lastFeed) {
    lastFeed = feedKey;
    const existing = new Map(Array.from(feed.children, (item) => [item.dataset.id, item]));
    const current = new Set(messages.map((message) => message.id));
    for (const [id, item] of existing) if (!current.has(id)) item.remove();
    for (const message of messages) {
      if (existing.has(message.id)) continue;
      const item = element("li");
      item.dataset.id = message.id;
      const date = new Date(message.at);
      const time = element("time", date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }));
      time.dateTime = message.at;
      item.append(element("strong", message.author), time, element("p", message.text));
      feed.append(item);
    }
    feed.scrollTop = feed.scrollHeight;
  }
}

function submit(selector, callback) {
  $(selector).addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    act(() => callback(Object.fromEntries(new FormData(form)), form), event.submitter);
  });
}

submit("#create-room", async ({ ownerName, goal, repository }) => {
  const room = await request("/api/rooms", { ownerName, goal, repository, lobby: true });
  $("#project-prompt").value = goal;
  await connectNewSession({ roomId: room.roomId, token: room.adminToken, joinCode: room.joinCode });
});

submit("#reconnect-form", async ({ roomId, token }) => {
  await connect({ roomId: roomId.trim(), token: token.trim() });
  dialog.close();
});

submit("#join-room", async ({ ownerName, name, capabilities }) => {
  const roomId = invite.get("room");
  const result = await request(`/api/rooms/${encodeURIComponent(roomId)}/devices`, {
    joinCode: invite.get("invite"), ownerName, name,
    sessions: [{ id: "local", name, role: "Contributor", runtime: "codex", capabilities: capabilities.split(",").map((value) => value.trim()).filter(Boolean) }],
  });
  await connectNewSession({ roomId, token: result.deviceToken, deviceId: result.deviceId });
});

submit("#invite-link-form", async ({ url }) => {
  const link = new URL(url);
  const params = new URLSearchParams(link.hash.slice(1));
  if (!["http:", "https:"].includes(link.protocol) || !params.get("room") || !params.get("invite")) {
    throw new Error("Enter a valid Agent Room invite link");
  }
  if (link.origin === location.origin) {
    location.hash = link.hash;
    location.reload();
  } else {
    location.assign(link.href);
  }
});

submit("#prompt-form", async ({ prompt }) => {
  await request(roomPath("/roadmap"), { prompt }, auth);
  await refresh();
});

submit("#chat-form", async ({ text }, form) => {
  if ($("#chat-controls").disabled) return;
  await request(roomPath("/chat"), { text }, auth);
  await refresh();
  form.reset();
});

for (const [selector, action] of [["#approve", "approve"], ["#pause", "pause"]]) {
  $(selector).addEventListener("click", () => act(async () => {
    await request(roomPath("/execution"), { action }, auth);
    await refresh();
  }));
}

$("#start-call").addEventListener("click", () => act(async () => {
  await request(roomPath("/start"), {}, auth);
  await refresh();
}));

async function prepareSetup(force = false) {
  if (!force && setup && setup.expires > Date.now()) return setup;
  if (setupRequest) return setupRequest;
  const current = auth;
  setupRequest = request(roomPath("/setup"), {}, current).then(({ ticket }) => {
    if (auth !== current) throw new Error("The active room changed");
    setup = { ticket, expires: Date.now() + 4 * 60_000 };
    const link = new URL("agentroom://connect");
    link.search = new URLSearchParams({ server: location.origin, ticket });
    for (const selector of ["#start-local-agent", "#main-connector", "#lobby-connector"]) $(selector).href = link.href;
    $("#start-local-agent").hidden = false;
    return setup;
  }).finally(() => { setupRequest = undefined; });
  return setupRequest;
}

async function showDownloads() {
  const links = $("#helper-downloads");
  links.replaceChildren();
  try {
    const { installers } = await request("/api/desktop/installers");
    for (const installer of installers) {
      const link = element("a", `Download for ${installer.name}`);
      link.href = installer.url;
      link.download = "";
      links.append(link);
    }
    if (!installers.length) links.append(element("p", "This room server has no desktop downloads. Ask your host for the helper."));
  } catch (error) {
    links.append(element("p", error.message));
  }
}

function showConnector() {
  $("#dialog-title").textContent = auth.deviceId ? "Connect your Codex agent" : "Connect the main Codex agent";
  $("#start-local-agent").textContent = auth.deviceId ? "Start My Agent" : "Start Main Agent";
  $("#create-room").hidden = $("#join-room").hidden = $("#reconnect").hidden = $("#invite-link-form").hidden = true;
  $("#connection-details").hidden = false;
  $("#other-room").hidden = Boolean(auth.deviceId);
  if (!dialog.open) dialog.showModal();
  $("#desktop-status").textContent = "Preparing a secure launch link…";
  void showDownloads();
  void act(async () => {
    try {
      await prepareSetup();
      $("#desktop-status").textContent = "Open the helper when your browser asks, then approve the connection there.";
    } catch (error) {
      $("#desktop-status").textContent = error.message;
    }
  });
}

$("#copy-owner").addEventListener("click", () => act(async () => {
  await navigator.clipboard.writeText(`AGENT_ROOM_ID=${auth.roomId}\nAGENT_ROOM_OWNER_TOKEN=${auth.token}`);
  dialog.close();
  notify("Owner credentials copied.");
}));

for (const selector of ["#start-local-agent", "#main-connector", "#lobby-connector"]) {
  $(selector).addEventListener("click", (event) => {
    if (!setup || setup.expires <= Date.now()) {
      event.preventDefault();
      showConnector();
      return;
    }
    if (dialog.open) {
      $("#desktop-status").textContent = "Approve the room in the helper. If it didn’t open, install and open the application first.";
      $("#refresh-setup").hidden = false;
    } else {
      notify("Approve the room in the helper. Open setup from the header if you still need to install it.");
    }
  });
}
$("#refresh-setup").addEventListener("click", () => act(async () => {
  $("#start-local-agent").hidden = true;
  await prepareSetup(true);
  $("#desktop-status").textContent = "Launch link refreshed. Open the helper to approve the connection.";
}));
for (const [selector, change] of [["#agent-previous", -1], ["#agent-next", 1]]) {
  $(selector).addEventListener("click", () => { agentPage += change; render(); });
}

function copyInvite() { return act(async () => {
  const { joinCode } = await request(roomPath("/invite"), undefined, auth);
  const link = new URL("/", location.origin);
  link.hash = new URLSearchParams({ room: auth.roomId, invite: joinCode });
  await navigator.clipboard.writeText(link.href);
  notify("Invite copied.");
}); }

$("#invite").addEventListener("click", copyInvite);
$("#lobby-invite").addEventListener("click", copyInvite);

function openCreate() {
  $("#dialog-title").textContent = "Open a workspace";
  $("#create-room").hidden = $("#reconnect").hidden = false;
  $("#join-room").hidden = $("#connection-details").hidden = $("#invite-link-form").hidden = true;
  if (!dialog.open) dialog.showModal();
}

$("#open-room").addEventListener("click", () => snapshot ? showConnector() : openCreate());
$("#other-room").addEventListener("click", openCreate);
$("#create-from-landing").addEventListener("click", openCreate);
$("#join-from-landing").addEventListener("click", () => {
  $("#dialog-title").textContent = "Join with an invite";
  $("#create-room").hidden = $("#reconnect").hidden = $("#join-room").hidden = $("#connection-details").hidden = true;
  $("#invite-link-form").hidden = false;
  dialog.showModal();
});
$("#close-room").addEventListener("click", () => dialog.close());

$("#retry-room").addEventListener("click", () => void restoreRoom(true));
dialog.addEventListener("close", () => {
  if (!waitingForInvite) return;
  waitingForInvite = false;
  history.replaceState({}, "", location.pathname);
  void restoreRoom(true);
});

function initialize() {
  render();
  const invitedRoom = invite.get("room");
  if (invitedRoom && invite.get("invite") && auth?.roomId !== invitedRoom) {
    waitingForInvite = true;
    $("#dialog-title").textContent = "Join Agent Room";
    $("#create-room").hidden = $("#reconnect").hidden = true;
    $("#join-room").hidden = false;
    dialog.showModal();
    return;
  }
  void restoreRoom();
}

initialize();
setInterval(() => void restoreRoom(), 2000);
