const $ = (selector) => document.querySelector(selector);
const dialog = $("#room-dialog");
const invite = new URLSearchParams(location.hash.slice(1));
const storageKey = "agent-room-workspace";
const demo = {
  goal: "Build room", ownerName: "Alex",
  devices: [
    { id: "mira", name: "Mira", ownerName: "Sam", status: "online", sessions: [{ id: "ui", name: "Mira", role: "Frontend" }] },
    { id: "atlas", name: "Atlas", ownerName: "Jordan", status: "online", sessions: [{ id: "core", name: "Atlas", role: "Backend" }] },
    { id: "pixel", name: "Pixel", ownerName: "Taylor", status: "online", sessions: [{ id: "qa", name: "Pixel", role: "Tests" }] },
  ],
  tasks: [
    { targetDeviceId: "mira", targetSessionId: "ui", status: "coding", branch: "agent-room/mira", file: "src/workspace.tsx" },
    { targetDeviceId: "atlas", targetSessionId: "core", status: "testing", branch: "agent-room/atlas" },
  ],
  messages: [],
};
let auth;
try { auth = JSON.parse(sessionStorage.getItem(storageKey)); } catch { auth = null; }
let snapshot = demo;
let lastFeed = "";
let lastRoadmap = "";
let noticeTimer;
const statuses = {
  waiting_for_agent: "Waiting for another device", assigned: "Assigned", acknowledged: "Received", coding: "Coding", testing: "Running tests",
  blocked: "Troubleshooting", review: "In review", approved: "Approved",
};

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function addMessage(author, text) {
  demo.messages.push({ author, text, at: new Date().toISOString(), id: crypto.randomUUID() });
}

addMessage("Orchestrator", "I’ve opened the workspace. Send a project brief when you’re ready to plan.");
addMessage("Mira", "The workspace shell is in progress on my branch.");
addMessage("Atlas", "I’m running the service tests while Mira builds the interface.");

async function request(path, body, credentials) {
  const headers = {};
  if (body) headers["content-type"] = "application/json";
  if (credentials) headers.authorization = `Bearer ${credentials.token}`;
  if (credentials?.deviceId) headers["x-agent-device"] = credentials.deviceId;
  const response = await fetch(path, { headers, method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || `Request failed (${response.status})`);
  return data;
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

async function connect(credentials) {
  const data = await request(`/api/rooms/${encodeURIComponent(credentials.roomId)}`, undefined, credentials);
  auth = credentials;
  sessionStorage.setItem(storageKey, JSON.stringify(auth));
  snapshot = data;
  render();
}

async function refresh() {
  const current = auth;
  if (!current) return;
  const data = await request(roomPath(), undefined, current);
  if (current !== auth) return;
  snapshot = data;
  render();
}

function tile(name, role, owner, status, work) {
  const card = element("article", "", "tile");
  if (["Planning", "Coding", "Running tests", "Reviewing"].includes(status)) card.classList.add("active");
  const avatar = element("span", name.slice(0, 2).toUpperCase(), "avatar");
  avatar.setAttribute("aria-hidden", "true");
  const details = element("div");
  details.append(element("h3", name), element("p", `${role} · ${owner}`, "meta"));
  if (work) details.append(element("code", work));
  card.append(element("span", status, "status"), avatar, details);
  return card;
}

function render() {
  const { goal, ownerName, devices, tasks, roadmap, execution, messages } = snapshot;
  const host = !auth?.deviceId;
  $("#connection").textContent = auth ? (host ? "Live · Host" : "Live · Contributor") : "Demo session";
  $("#invite").hidden = !auth || !host;
  $("#copy-owner").hidden = !auth || !host;
  $("#room-title").textContent = goal;
  $("#prompt-form").hidden = !host || tasks.some((task) => task.roadmapIndex !== undefined) || execution === "running";
  $("#execution").hidden = !roadmap || !host;
  $("#approve").disabled = execution === "running";
  $("#approve").textContent = execution === "paused" ? "Resume dispatch" : "Approve & run";
  $("#pause").disabled = execution !== "running";

  const cards = [tile("Orchestrator", "Project lead", ownerName,
    tasks.some((task) => task.status === "review") ? "Reviewing" : execution === "running" ? "Coordinating" : "Idle")];
  for (const device of devices) {
    for (const session of device.sessions) {
      const task = tasks.find((item) => item.targetDeviceId === device.id && item.targetSessionId === session.id && item.status !== "approved");
      cards.push(tile(session.name, session.role, device.ownerName,
        device.exhaustedSessions?.includes(session.id) ? "Out of tokens"
          : device.status === "offline" ? "Offline" : statuses[task?.status] ?? "Idle", [task?.file, task?.branch].filter(Boolean).join(" · ")));
    }
  }
  $("#agents").replaceChildren(...cards);
  $("#participant-count").textContent = `${cards.length} ${cards.length === 1 ? "participant" : "participants"}`;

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
  const room = await request("/api/rooms", { ownerName, goal, repository: repository || undefined });
  await connect({ roomId: room.roomId, token: room.adminToken, joinCode: room.joinCode });
  $("#project-prompt").value = goal;
  dialog.close();
  notify("Room created. Draft your roadmap to get started.");
});

submit("#reconnect-form", async ({ roomId, token }) => {
  await connect({ roomId: roomId.trim(), token: token.trim() });
  dialog.close();
});

submit("#join-room", async ({ ownerName, name, capabilities }) => {
  const roomId = invite.get("room");
  const result = await request(`/api/rooms/${encodeURIComponent(roomId)}/devices`, {
    joinCode: invite.get("invite"), ownerName, name,
    sessions: [{ id: "local", name, role: "Contributor", runtime: "other", capabilities: capabilities.split(",").map((value) => value.trim()).filter(Boolean) }],
  });
  await connect({ roomId, token: result.deviceToken, deviceId: result.deviceId });
  history.replaceState({}, "", location.pathname);
  showConnector();
});

submit("#prompt-form", async ({ prompt }) => {
  if (auth) {
    await request(roomPath("/roadmap"), { prompt }, auth);
    await refresh();
  } else {
    demo.roadmap = { specification: prompt, architecture: "Separate the user workflow, core service, and acceptance tests.",
      tasks: ["Build the interface", "Implement the service", "Check acceptance criteria"].map((title, index) => ({
        title, description: `${title} for “${prompt}”`, capability: ["frontend", "backend", "testing"][index],
      })) };
    demo.execution = "draft";
    addMessage("Orchestrator", "The roadmap is ready for your review.");
    render();
  }
});

submit("#chat-form", async ({ text }, form) => {
  if (auth) {
    await request(roomPath("/chat"), { text }, auth);
    await refresh();
  } else {
    addMessage("You", text);
    render();
  }
  form.reset();
});

for (const [selector, action] of [["#approve", "approve"], ["#pause", "pause"]]) {
  $(selector).addEventListener("click", () => act(async () => {
    if (auth) {
      await request(roomPath("/execution"), { action }, auth);
      await refresh();
    } else {
      demo.execution = action === "approve" ? "running" : "paused";
      addMessage("Orchestrator", action === "approve" ? "Dispatch is active. I’m matching tasks to available agents." : "Dispatch paused.");
      render();
    }
  }));
}

function showConnector() {
  $("#dialog-title").textContent = "Connect your local agent";
  $("#create-room").hidden = $("#join-room").hidden = $("#reconnect").hidden = true;
  $("#connection-details").hidden = false;
  $("#connector").textContent = [
    `AGENT_ROOM_SERVER=${location.origin}`, `AGENT_ROOM_ID=${auth.roomId}`,
    `AGENT_ROOM_DEVICE_ID=${auth.deviceId}`, `AGENT_ROOM_DEVICE_TOKEN=${auth.token}`, "pnpm dev:node",
  ].join(" ");
  if (!dialog.open) dialog.showModal();
}

$("#copy-owner").addEventListener("click", () => act(async () => {
  await navigator.clipboard.writeText(`AGENT_ROOM_ID=${auth.roomId}\nAGENT_ROOM_OWNER_TOKEN=${auth.token}`);
  dialog.close();
  notify("Owner credentials copied.");
}));

$("#copy-connector").addEventListener("click", () => act(async () => {
  await navigator.clipboard.writeText($("#connector").textContent);
  notify("Connector command copied.");
}));

$("#invite").addEventListener("click", () => act(async () => {
  const { joinCode } = await request(roomPath("/invite"), undefined, auth);
  const link = new URL("/", location.origin);
  link.hash = new URLSearchParams({ room: auth.roomId, invite: joinCode });
  await navigator.clipboard.writeText(link.href);
  notify("Invite copied.");
}));

$("#open-room").addEventListener("click", () => {
  if (auth?.deviceId) showConnector();
  else if (!dialog.open) dialog.showModal();
});
$("#close-room").addEventListener("click", () => dialog.close());

if (invite.has("room") && invite.has("invite")) {
  $("#dialog-title").textContent = "Join Agent Room";
  $("#create-room").hidden = $("#reconnect").hidden = true;
  $("#join-room").hidden = false;
  dialog.showModal();
}

render();
if (auth) act(() => connect(auth));
setInterval(refreshLive, 2000);
async function refreshLive() {
  try { await refresh(); } catch { $("#connection").textContent = "Connection interrupted"; }
}
let demoStep = 0;
const demoUpdates = [
  ["Atlas", "Service tests passed.", "review"],
  ["Atlas", "Review found an edge case. I’m revisiting the handler.", "blocked"],
  ["Atlas", "The fix is on my branch. Tests are running again.", "testing"],
  ["Atlas", "The revised commit passed review.", "approved"],
];
setInterval(() => {
  if (auth || demo.execution !== "running" || demoStep >= demoUpdates.length) return;
  const [author, text, status] = demoUpdates[demoStep++];
  demo.tasks[1].status = status;
  demo.tasks[1].roadmapIndex = 1;
  addMessage(author, text);
  render();
}, 4200);
