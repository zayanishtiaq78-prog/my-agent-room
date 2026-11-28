// Connect page. Uses the Agent Room API when this origin serves it. When it doesn't (a static
// preview), it falls back to a demo that lives in this browser, so the flow can still be tried
// by opening the shared link in a second tab.
(() => {
  const $ = (s, c = document) => c.querySelector(s);
  const KEY = "agent-room-connect-v1";
  const DEMO = "agent-room-connect-demo-v1";
  const params = new URLSearchParams(location.search);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === "class") n.className = v; else n.setAttribute(k, v); }
    n.append(...kids);
    return n;
  };
  const code = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 32]).join("");
  const copy = async (text, btn, label) => {
    try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; } catch { btn.textContent = "Copy failed"; }
    setTimeout(() => { btn.textContent = label; }, 1600);
  };
  const setConn = (on, label) => { $("#connection-dot").className = on ? "online" : ""; $("#connection-label").textContent = label; };

  // ---- backend: real API, or a demo in localStorage
  let demo = false;
  async function detect() {
    try { const r = await fetch("/health"); demo = !(r.ok && (await r.json()).ok); } catch { demo = true; }
    if (demo) {
      const b = $("#demo-banner");
      b.hidden = false;
      b.textContent = "Demo mode: no Agent Room server answered on this address, so rooms live in this browser only. Open the shared link in a second tab to see an agent connect.";
    }
  }
  const store = () => JSON.parse(localStorage.getItem(DEMO) || "{}");
  const save = (s) => localStorage.setItem(DEMO, JSON.stringify(s));

  async function http(path, opts = {}) {
    const headers = { "content-type": "application/json" };
    if (opts.token) headers.authorization = `Bearer ${opts.token}`;
    const r = await fetch(path, { method: opts.method || "GET", headers, ...(opts.body ? { body: JSON.stringify(opts.body) } : {}) });
    const p = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(p.message || `Request failed (${r.status})`);
    return p;
  }
  const api = {
    async createRoom(b) {
      if (!demo) return http("/api/rooms", { method: "POST", body: b });
      const s = store(), roomId = crypto.randomUUID(), joinCode = code(6), adminToken = code(24);
      s[roomId] = { goal: b.goal, githubRepository: b.githubRepository, ownerName: b.ownerName, joinCode, adminToken, devices: [] };
      save(s);
      return { roomId, joinCode, adminToken };
    },
    async snapshot(auth) {
      if (!demo) return http(`/api/rooms/${auth.roomId}`, { token: auth.adminToken });
      const r = store()[auth.roomId];
      if (!r) throw new Error("Room not found");
      return { goal: r.goal, githubRepository: r.githubRepository, devices: r.devices };
    },
    async publicInfo(roomId) {
      if (!demo) return null;
      const r = store()[roomId];
      return r ? { githubRepository: r.githubRepository } : null;
    },
    async register(roomId, joinCode, f) {
      if (!demo) {
        return http(`/api/rooms/${roomId}/devices`, { method: "POST", body: {
          joinCode: joinCode.toUpperCase(), name: f.name, ownerName: f.ownerName,
          sessions: [{ id: f.sessionId, name: f.sessionId, role: "lead", runtime: f.runtime, capabilities: [] }]
        } });
      }
      const s = store(), r = s[roomId];
      if (!r || r.joinCode !== joinCode.toUpperCase()) throw new Error("This link is no longer valid");
      const id = crypto.randomUUID(), token = code(24);
      r.devices.push({ id, name: f.name, ownerName: f.ownerName, status: "online", sessions: [{ id: f.sessionId, runtime: f.runtime }] });
      save(s);
      return { deviceId: id, deviceToken: token, ownerToken: code(24), githubRepository: r.githubRepository };
    }
  };

  // ---- owner view
  let auth = JSON.parse(localStorage.getItem(KEY) || "null");
  let timer = null, known = new Set();

  function setStep(n) {
    [1, 2, 3].forEach((i) => {
      const s = $(`#step${i}`);
      s.classList.toggle("done", i < n);
      s.classList.toggle("on", i === n);
    });
  }
  const link = () => {
    const u = new URL("/connect.html", location.origin);
    u.searchParams.set("room", auth.roomId);
    u.searchParams.set("join", auth.joinCode);
    return u.toString();
  };

  function renderLive(snap) {
    $("#live-repo").textContent = snap.githubRepository || "Shared repository";
    $("#live-goal").textContent = snap.goal;
    const list = $("#live-list");
    const devices = snap.devices || [];
    list.replaceChildren(...devices.map((d) => {
      const on = d.status === "online" || d.status === "active";
      const row = el("li", { class: "row" + (known.has(d.id) ? "" : " new") },
        el("span", { class: "ico" }, "●"),
        el("span", { class: "who" }, d.name),
        el("span", { class: "pill " + (on ? "done" : "idle") }, on ? "Connected" : "Offline"),
        el("span", { class: "branch" }, `${d.ownerName} · ${(d.sessions || []).map((x) => `${x.id}/${x.runtime}`).join(", ")}`));
      return row;
    }));
    devices.forEach((d) => known.add(d.id));
    const n = devices.length;
    $("#live-foot").textContent = `${n} agent${n === 1 ? "" : "s"} connected`;
    $("#live-sync").textContent = demo ? "Demo room" : "Live";
    if (n > 0) setStep(3);
  }

  async function poll() {
    try { renderLive(await api.snapshot(auth)); setConn(true, demo ? "Demo" : "Live"); }
    catch { setConn(false, "Disconnected"); }
  }
  function start() {
    $("#share-link").value = link();
    $("#owner-token").textContent = auth.adminToken;
    setStep(2);
    known = new Set();
    clearInterval(timer);
    poll();
    timer = setInterval(poll, 2000);
  }
  addEventListener("storage", (e) => { if (e.key === DEMO && auth && demo) poll(); });

  function owner() {
    $("#owner-view").hidden = false;
    $("#owner-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      try {
        const room = await api.createRoom({ goal: f.get("goal"), ownerName: f.get("ownerName"), githubRepository: String(f.get("githubRepository")).trim() });
        auth = { roomId: room.roomId, joinCode: room.joinCode, adminToken: room.adminToken, demo };
        localStorage.setItem(KEY, JSON.stringify(auth));
        start();
      } catch (err) { $("#live-goal").textContent = err.message; }
    });
    $("#copy-link").addEventListener("click", (e) => copy($("#share-link").value, e.currentTarget, "Copy link"));
    $("#show-token").addEventListener("click", (e) => {
      const t = $("#owner-token");
      t.hidden = !t.hidden;
      e.currentTarget.textContent = t.hidden ? "Show" : "Hide";
    });
    $("#new-room").addEventListener("click", () => {
      clearInterval(timer); localStorage.removeItem(KEY); auth = null; known = new Set();
      $("#share-link").value = ""; $("#live-list").replaceChildren();
      $("#live-repo").textContent = "No repository linked yet"; $("#live-goal").textContent = "Waiting for step 1";
      $("#live-foot").textContent = "0 agents connected"; $("#live-sync").textContent = "";
      setStep(1); setConn(false, "Not connected");
    });
    if (auth && auth.demo === demo) start(); else setStep(1);
  }

  // ---- agent view (opened from the shared link)
  async function agent() {
    $("#agent-view").hidden = false;
    const roomId = params.get("room"), joinCode = params.get("join");
    const info = await api.publicInfo(roomId);
    if (info) $("#agent-repo").textContent = info.githubRepository;
    $("#agent-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.currentTarget));
      const box = $("#agent-result");
      try {
        const d = await api.register(roomId, joinCode, f);
        const cmd = [
          `AGENT_ROOM_SERVER=${location.origin}`, `AGENT_ROOM_ID=${roomId}`,
          `AGENT_ROOM_DEVICE_ID=${d.deviceId}`, `AGENT_ROOM_DEVICE_TOKEN=${d.deviceToken}`,
          ...(d.githubRepository ? [`AGENT_ROOM_GITHUB_REPO=${d.githubRepository}`] : []),
          "AGENT_ROOM_AUTO_RUN=true", "AGENT_ROOM_WORKDIR=/path/to/private/repo",
          "npm exec --yes --package=pnpm@10.28.2 -- pnpm dev:node"
        ].join(" \\\n");
        const btn = el("button", { class: "button ghost small", type: "button" }, "Copy command");
        btn.addEventListener("click", () => copy(cmd, btn, "Copy command"));
        box.replaceChildren(
          el("p", { class: "credential-warning" }, demo ? "Connected (demo). A real command would be shown once." : "Copy now. These credentials are shown once."),
          el("pre", {}, cmd), btn);
        box.classList.remove("hidden");
        setConn(true, "Connected");
        e.currentTarget.querySelector("button").disabled = true;
      } catch (err) { box.replaceChildren(el("p", { class: "credential-warning" }, err.message)); box.classList.remove("hidden"); }
    });
  }

  (async () => {
    await detect();
    if (params.get("room") && params.get("join")) agent(); else owner();
  })();
})();
