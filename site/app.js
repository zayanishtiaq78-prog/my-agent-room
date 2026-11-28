const storageKey = "agent-room-control-v1";
const state = {
  auth: JSON.parse(localStorage.getItem(storageKey) || "null"),
  snapshot: null,
  polling: null,
};

const $ = (selector) => document.querySelector(selector);
const onboarding = $("#onboarding");
const dashboard = $("#dashboard");

$("#create-room-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  await action(async () => {
    const room = await api("/api/rooms", {
      method: "POST",
      body: {
        goal: form.get("goal"), ownerName: form.get("ownerName"),
        githubRepository: String(form.get("githubRepository")).trim(),
      },
      auth: false,
    });
    saveAuth({
      roomId: room.roomId, adminToken: room.adminToken, joinCode: room.joinCode,
      accessRole: "room_owner",
    });
    await openDashboard();
    toast("Mission room created. Save the owner token securely.");
  });
});

$("#connect-room-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  saveAuth({
    roomId: String(form.get("roomId")).trim(),
    adminToken: String(form.get("adminToken")).trim(),
    joinCode: String(form.get("joinCode") || "").trim().toUpperCase(),
    accessRole: "room_owner",
  });
  await action(openDashboard);
});

$("#join-device-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  await action(async () => {
    const roomId = String(form.get("roomId")).trim();
    const collaborator = await api(`/api/rooms/${roomId}/collaborators`, {
      method: "POST", auth: false,
      body: {
        inviteToken: String(form.get("inviteToken")).trim(),
        name: form.get("name"),
      },
    });
    saveAuth({
      roomId, accessToken: collaborator.accessToken, accessRole: "collaborator",
    });
    history.replaceState({}, "", location.pathname);
    await openDashboard();
    toast("Joined the shared mission. The repository remains private.");
  });
});

$("#new-task-toggle").addEventListener("click", () => toggle("#new-task-form"));
$("#register-device-toggle").addEventListener("click", () => toggle("#register-device-form"));
$("#leave-room").addEventListener("click", () => {
  localStorage.removeItem(storageKey);
  state.auth = null;
  state.snapshot = null;
  clearInterval(state.polling);
  dashboard.classList.add("hidden");
  onboarding.classList.remove("hidden");
  setConnection(false, "Not connected");
});

$("#copy-invite").addEventListener("click", async () => {
  await action(async () => {
    const created = await api(`/api/rooms/${state.auth.roomId}/invites`, {
      method: "POST", body: { expiresInHours: 24 },
    });
    const invite = new URL(location.origin);
    invite.searchParams.set("room", state.auth.roomId);
    invite.searchParams.set("invite", created.inviteToken);
    await navigator.clipboard.writeText(`Join my Agent Room\n${invite}`);
    toast("One-time 24-hour browser invite copied");
  });
});

function connectorCommand(roomId, device) {
  return [
    `AGENT_ROOM_SERVER=${location.origin}`,
    `AGENT_ROOM_ID=${roomId}`,
    `AGENT_ROOM_DEVICE_ID=${device.deviceId}`,
    `AGENT_ROOM_DEVICE_TOKEN=${device.deviceToken}`,
    ...(device.githubRepository ? [`AGENT_ROOM_GITHUB_REPO=${device.githubRepository}`] : []),
    "AGENT_ROOM_AUTO_RUN=true",
    "AGENT_ROOM_WORKDIR=/path/to/private/repo",
    "npm exec --yes --package=pnpm@10.28.2 -- pnpm dev:node",
  ].join(" \\\n");
}

$("#decision-token").addEventListener("change", (event) => {
  state.auth.decisionToken = event.target.value;
  saveAuth(state.auth);
  refreshOwnerData();
});

$("#new-task-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formElement = event.currentTarget;
  const form = new FormData(formElement);
  const [targetDeviceId, targetSessionId] = String(form.get("target")).split("|");
  const dependencyTaskIds = form.getAll("dependencies").map(String);
  await action(async () => {
    await api(`/api/rooms/${state.auth.roomId}/tasks`, {
      method: "POST",
      body: {
        title: form.get("title"), description: form.get("description"),
        targetDeviceId, targetSessionId, dependencyTaskIds,
        ...(form.get("requiredApprovalKind")
          ? { requiredApprovalKind: form.get("requiredApprovalKind") }
          : {}),
      },
    });
    formElement.reset();
    formElement.classList.add("hidden");
    await refresh();
    toast("Task assigned");
  });
});

$("#register-device-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  await action(async () => {
    const device = await api(`/api/rooms/${state.auth.roomId}/devices`, {
      method: "POST", auth: false,
      body: {
        joinCode: String(form.get("joinCode")).toUpperCase(),
        name: form.get("name"), ownerName: form.get("ownerName"),
        sessions: [{
          id: form.get("sessionId"), name: form.get("sessionId"), role: "lead",
          runtime: form.get("runtime"), capabilities: [],
        }],
      },
    });
    const box = $("#device-command");
    const command = connectorCommand(state.auth.roomId, device);
    box.replaceChildren(element("p", { className: "credential-warning" }, "Copy now — credentials are shown once."),
      element("pre", {}, command),
      element("p", {}, `Device owner token: ${device.ownerToken}`));
    box.classList.remove("hidden");
    state.auth.joinCode = String(form.get("joinCode")).toUpperCase();
    saveAuth(state.auth);
    await refresh();
    toast("Device registered");
  });
});

async function openDashboard() {
  await refresh();
  onboarding.classList.add("hidden");
  dashboard.classList.remove("hidden");
  const isOwner = state.snapshot.accessRole === "room_owner";
  $("#copy-invite").classList.toggle("hidden", !isOwner);
  $("#register-device-toggle").classList.toggle("hidden", !isOwner);
  $("#owner-approvals").classList.toggle("hidden", !isOwner);
  $("#decision-token").value = state.auth.decisionToken || state.auth.adminToken || "";
  const joinInput = $("#register-device-form [name=joinCode]");
  if (state.auth.joinCode) joinInput.value = state.auth.joinCode;
  clearInterval(state.polling);
  state.polling = setInterval(() => refresh(true), 2_500);
}

async function refresh(silent = false) {
  try {
    state.snapshot = await api(`/api/rooms/${state.auth.roomId}`);
    setConnection(true, "Live");
    render();
    await refreshOwnerData();
  } catch (error) {
    setConnection(false, "Disconnected");
    if (!silent) throw error;
  }
}

async function refreshOwnerData() {
  if (!state.auth || !state.snapshot) return;
  if (state.snapshot.accessRole !== "room_owner") {
    renderApprovals([]);
    renderAttention(state.snapshot.attention);
    return;
  }
  const token = $("#decision-token").value || state.auth.adminToken;
  try {
    const [approvals, attention] = await Promise.all([
      api(`/api/rooms/${state.auth.roomId}/approvals`, { token }),
      api(`/api/rooms/${state.auth.roomId}/attention`, { token }),
    ]);
    renderApprovals(approvals);
    renderAttention(attention);
  } catch {
    renderApprovals([]);
    renderAttention([]);
    $("#approvals").prepend(empty("Decision token cannot open this inbox"));
  }
}

function render() {
  const room = state.snapshot;
  $("#mission-goal").textContent = room.goal;
  const active = room.tasks.filter((task) => !["completed", "failed", "cancelled"].includes(task.status)).length;
  const completed = room.tasks.filter((task) => task.status === "completed").length;
  const online = room.devices.filter((device) => device.status === "online").length;
  const openAttention = room.attention.filter((item) => item.status === "open").length;
  $("#stats").replaceChildren(
    stat("Devices online", `${online}/${room.devices.length}`, online ? "green" : "muted"),
    stat("Active tasks", active, "blue"),
    stat("Completed", completed, "green"),
    stat("Needs attention", openAttention, openAttention ? "amber" : "muted"),
  );
  renderTasks(room.tasks);
  renderDevices(room.devices);
  renderSupervisor(room.supervisor, room.devices, room.accessRole === "room_owner");
  populateTargets(room.devices);
  populateDependencies(room.tasks);
}

function renderTasks(tasks) {
  const target = $("#tasks");
  if (!tasks.length) return target.replaceChildren(empty("No tasks yet. Assign the first bounded outcome."));
  target.replaceChildren(...tasks.map((task) => {
    const card = element("article", { className: `task-card status-${task.status}` });
    card.append(
      element("div", { className: "task-top" },
        element("span", { className: "task-status" }, task.status),
        element("span", { className: "attempt" }, `attempt ${task.attempt}`)),
      element("h3", {}, task.title),
      element("p", {}, task.description),
      element("div", { className: "task-meta" },
        element("span", {}, short(task.targetDeviceId)),
        element("span", {}, task.targetSessionId),
        task.ready ? element("span", { className: "ready" }, "ready") : element("span", {}, "waiting")),
    );
    if (task.requiredApprovalKind) card.append(element("div", { className: "gate" }, `${task.requiredApprovalKind} gate`));
    if (task.dependencyTaskIds.length) {
      const dependencies = element("div", { className: "dependencies" },
        element("span", {}, "depends on"),
        ...task.dependencyTaskIds.map((id) => element("code", {}, short(id))),
      );
      card.append(dependencies);
    }
    if (task.result?.summary) card.append(element("div", { className: "result" }, task.result.summary));
    if (task.githubIssue) {
      card.append(element("a", {
        className: "github-link", href: task.githubIssue.url, target: "_blank", rel: "noreferrer",
      }, `GitHub issue #${task.githubIssue.number}`));
    }
    return card;
  }));
}

function renderDevices(devices) {
  const target = $("#devices");
  if (!devices.length) return target.replaceChildren(empty("No connectors registered"));
  target.replaceChildren(...devices.map((device) => {
    const row = element("div", { className: "device-row" });
    row.append(
      element("span", { className: `presence ${device.status}` }),
      element("div", { className: "device-copy" },
        element("strong", {}, device.name),
        element("small", {}, `${device.ownerName} · ${device.sessions.map((s) => `${s.id}/${s.runtime}`).join(", ")}`)),
    );
    return row;
  }));
}

function renderSupervisor(supervisor, devices, canPromote) {
  const target = $("#supervisor");
  const current = supervisor
    ? element("div", { className: `supervisor-card ${supervisor.status}` },
      element("div", { className: "supervisor-orb" }, supervisor.status === "active" ? "●" : "○"),
      element("div", {}, element("strong", {}, `${supervisor.sessionId} · epoch ${supervisor.epoch}`),
        element("small", {}, `${supervisor.status}${supervisor.unavailableReason ? ` · ${supervisor.unavailableReason}` : ""}`)))
    : empty("No supervisor assigned");
  const choices = element("div", { className: "supervisor-choices" });
  if (canPromote) {
    for (const device of devices) {
      for (const session of device.sessions) {
        const button = element("button", { className: "button ghost small", type: "button" },
          `Promote ${device.name}/${session.id}`);
        button.addEventListener("click", () => promote(device.id, session.id));
        choices.append(button);
      }
    }
  }
  target.replaceChildren(current, choices);
}

async function promote(deviceId, sessionId) {
  await action(async () => {
    await api(`/api/rooms/${state.auth.roomId}/supervisor/promote`, {
      method: "POST",
      body: {
        commandId: crypto.randomUUID(), deviceId, sessionId,
        reason: "Promoted from control room", leaseDurationSeconds: 45,
      },
    });
    await refresh();
    toast("Supervisor promoted with recovery context");
  });
}

function renderApprovals(approvals) {
  const target = $("#approvals");
  const pending = approvals.filter((approval) => approval.status === "pending");
  if (!pending.length) return target.replaceChildren(empty("No pending approvals"));
  target.replaceChildren(...pending.map((approval) => {
    const item = element("article", { className: "approval-item" },
      element("div", {}, element("strong", {}, approval.summary),
        element("small", {}, `${approval.scope} · ${approval.kind} · ${approval.risk}`)));
    const actions = element("div", { className: "approval-actions" });
    for (const decision of ["approved", "denied"]) {
      const button = element("button", {
        className: `button small ${decision === "approved" ? "primary" : "ghost danger"}`,
        type: "button",
      }, decision === "approved" ? "Approve" : "Deny");
      button.addEventListener("click", () => decide(approval.id, decision));
      actions.append(button);
    }
    item.append(actions);
    return item;
  }));
}

async function decide(approvalId, decision) {
  const reason = prompt(`Reason for ${decision}:`);
  if (!reason) return;
  await action(async () => {
    await api(`/api/rooms/${state.auth.roomId}/approvals/${approvalId}/decisions`, {
      method: "POST", token: $("#decision-token").value,
      body: { commandId: crypto.randomUUID(), decision, reason },
    });
    await refresh();
    toast(`Approval ${decision}`);
  });
}

function renderAttention(items) {
  const target = $("#attention");
  const open = items.filter((item) => item.status === "open");
  if (!open.length) return target.replaceChildren(empty("Nothing needs human attention"));
  target.replaceChildren(...open.map((item) => element("article", { className: "attention-item" },
    element("span", { className: "attention-icon" }, "!"),
    element("div", {}, element("strong", {}, item.summary), element("small", {}, item.kind)))));
}

function populateTargets(devices) {
  const select = $("#new-task-form [name=target]");
  const previous = select.value;
  select.replaceChildren(...devices.flatMap((device) => device.sessions.map((session) =>
    element("option", { value: `${device.id}|${session.id}` }, `${device.name} · ${session.name} (${session.runtime})`))));
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
}

function populateDependencies(tasks) {
  const select = $("#new-task-form [name=dependencies]");
  const selected = new Set([...select.selectedOptions].map((option) => option.value));
  select.replaceChildren(...tasks.map((task) =>
    element("option", { value: task.id }, `${task.title} · ${task.status}`)));
  for (const option of select.options) option.selected = selected.has(option.value);
}

async function api(path, options = {}) {
  const headers = { "content-type": "application/json" };
  const token = options.token ?? state.auth?.accessToken ?? state.auth?.adminToken;
  if (options.auth !== false && token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(path, {
    method: options.method ?? "GET", headers,
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  }).catch(() => null);
  const payload = response ? await response.json().catch(() => ({})) : {};
  // a static host has no /api: say so plainly instead of "Request failed (404)"
  if (!response || (!response.ok && !payload.message)) throw new Error(NO_SERVER);
  if (!response.ok) throw new Error(payload.message || `Request failed (${response.status})`);
  return payload;
}

const NO_SERVER = "No room server is connected to this site yet. Try the sandbox room to see how a mission runs.";

async function action(operation, quiet = false) {
  try { await operation(); } catch (error) {
    // a saved room from an earlier visit cannot load without a server: forget it quietly
    if (error.message === NO_SERVER && quiet) { localStorage.removeItem(storageKey); state.auth = null; return; }
    toast(error.message || "Operation failed", true);
  }
}

function saveAuth(auth) {
  state.auth = auth;
  localStorage.setItem(storageKey, JSON.stringify(auth));
}

function setConnection(connected, label) {
  $("#connection-dot").className = connected ? "online" : "";
  $("#connection-label").textContent = label;
}

function toggle(selector) { $(selector).classList.toggle("hidden"); }
function short(value) { return value.slice(0, 8); }
function empty(message) { return element("p", { className: "empty" }, message); }
function stat(label, value, tone) { return element("div", { className: `stat ${tone}` }, element("strong", {}, String(value)), element("span", {}, label)); }
function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key === "className") node.className = value;
    else if (key === "value") node.value = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}
function toast(message, error = false) {
  const target = $("#toast");
  target.textContent = message;
  target.className = error ? "show error" : "show";
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { target.className = ""; }, error ? 6_000 : 3_500);
}

if (state.auth) action(openDashboard, true);
else {
  const invite = new URLSearchParams(location.search);
  const roomId = invite.get("room");
  const inviteToken = invite.get("invite");
  if (roomId) $("#join-device-form [name=roomId]").value = roomId;
  if (inviteToken) $("#join-device-form [name=inviteToken]").value = inviteToken;
}
