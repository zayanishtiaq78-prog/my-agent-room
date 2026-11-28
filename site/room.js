// Sandbox room: a pre-filled example mission that runs in this browser. Nothing is sent anywhere.
(() => {
  const $ = (s, c = document) => c.querySelector(s);
  const params = new URLSearchParams(location.search);
  const RO = params.get("view") === "1";
  const el = (tag, cls, html) => { const n = document.createElement(tag); if (cls) n.className = cls; if (html != null) n.innerHTML = html; return n; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const hex = () => [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 7);
  const toast = (m) => { const t = $("#toast"); t.textContent = m; t.classList.add("show"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 2200); };

  const goal = params.get("goal");
  if (goal) $("#goal").textContent = goal;
  if (RO) { $("#ro-banner").hidden = false; document.body.classList.add("ro"); }

  // ---- state
  const agents = [
    { id: "fe", name: "Frontend lead", dev: "Maya's MacBook", runtime: "claude", branch: "feat/game-scene", cost: 0.42, seen: 0 },
    { id: "be", name: "Backend lead", dev: "Studio PC", runtime: "codex", branch: "feat/api-score", cost: 0.31, seen: 1 },
    { id: "qa", name: "Testing lead", dev: "Linux box", runtime: "claude", branch: "test/e2e-suite", cost: 0.27, seen: 2 },
    { id: "ds", name: "Level designer", dev: "Ben's laptop", runtime: "gemini", branch: "design/island-v2", cost: 0.19, seen: 1 },
    { id: "dc", name: "Docs lead", dev: "Priya's laptop", runtime: "claude", branch: "docs/readme", cost: 0.08, seen: 3 }
  ];
  const tasks = [
    { id: 1, title: "Game scene and camera", a: "fe", st: "done", dep: null },
    { id: 2, title: "Score API and events", a: "be", st: "review", dep: null },
    { id: 3, title: "Collision and timer tests", a: "qa", st: "blocked", dep: 2 },
    { id: 4, title: "Island layout and cubes", a: "ds", st: "work", dep: 1 },
    { id: 5, title: "README and release notes", a: "dc", st: "work", dep: null }
  ];
  const approvals = [
    { id: 1, title: "Contract decision: POST /score body", from: "Testing lead", note: "Tests expect { points, time }. The API returns { score }. Which one wins?", st: "open", comments: [] },
    { id: 2, title: "Merge feat/api-score into main", from: "Backend lead", note: "128 tests passed. One reviewer approval needed.", st: "open", comments: [] },
    { id: 3, title: "Publish release notes", from: "Docs lead", note: "README and notes are ready for the release tag.", st: "open", comments: [] }
  ];
  const msgs = [
    ["Supervisor", "Mission started. Everyone take your branch."],
    ["Backend lead", "Pushed feat/api-score @ c4b8e1d. Score endpoint is up."],
    ["Testing lead", "I need the POST /score body shape before I can finish. Waiting on a decision."],
    ["Frontend lead", "Scene and camera are merged. Island can build on top."]
  ];
  const feed = [
    ["push", "Backend lead pushed feat/api-score", "c4b8e1d"],
    ["pr", "PR #14 opened: Score API and events", "needs review"],
    ["ci", "CI on test/e2e-suite: 128 passed", "green"],
    ["merge", "Frontend lead merged feat/game-scene", "into main"]
  ];
  let invites = [{ id: 1, code: "RM-" + hex().toUpperCase(), left: 23 * 3600 + 41 * 60 }];
  const stLabel = { done: "Done", review: "In review", blocked: "Blocked", work: "Working" };

  // ---- tabs
  function show(t) {
    document.querySelectorAll(".rtab").forEach((b) => b.classList.toggle("on", b.dataset.t === t));
    document.querySelectorAll(".rpane").forEach((p) => p.classList.toggle("hidden", p.id !== "t-" + t));
    if (t === "chat") { const m = $("#msgs"); m.scrollTop = m.scrollHeight; }
  }
  document.querySelectorAll(".rtab").forEach((b) => b.addEventListener("click", () => { show(b.dataset.t); history.replaceState(null, "", "#" + b.dataset.t); }));

  // ---- render
  function renderStats() {
    const open = approvals.filter((a) => a.st === "open").length;
    const done = tasks.filter((t) => t.st === "done").length;
    const online = agents.filter((a) => a.seen < 6).length;
    $("#stats").replaceChildren(
      ...[["green", online, "Agents online"], ["", `${done}/${tasks.length}`, "Tasks done"], ["blue", tasks.filter((t) => t.st === "work").length, "Working now"], ["amber", open, "Need you"]]
        .map(([c, v, l]) => el("div", "stat " + c, `<strong>${v}</strong><span>${l}</span>`)));
    const n = $("#ap-n"); n.textContent = open; n.hidden = open === 0;
  }
  function renderTasks() {
    $("#tasks").replaceChildren(...tasks.map((t) => {
      const a = agents.find((x) => x.id === t.a), d = tasks.find((x) => x.id === t.dep);
      const li = el("li", "task st-" + t.st);
      li.innerHTML = `<div><strong>${esc(t.title)}</strong><small>${esc(a.name)} · ${esc(a.branch)}</small>${d ? `<small class="dep">waits for: ${esc(d.title)}</small>` : ""}</div><span class="pill2 ${t.st}">${stLabel[t.st]}</span>`;
      return li;
    }));
    drawDeps();
  }
  function drawDeps() {
    const svg = $("#deps"), W = 600, xs = (i) => 60 + i * ((W - 120) / Math.max(1, tasks.length - 1));
    const pos = new Map(tasks.map((t, i) => [t.id, [xs(i), 65]]));
    let s = "";
    tasks.forEach((t) => { if (t.dep && pos.has(t.dep)) { const [x1] = pos.get(t.dep), [x2] = pos.get(t.id); const mid = (x1 + x2) / 2; s += `<path class="edge ${t.st === "blocked" ? "blk" : ""}" d="M${x1} 65 Q${mid} ${t.st === "blocked" ? 10 : 20} ${x2} 65"/>`; } });
    tasks.forEach((t) => { const [x, y] = pos.get(t.id); s += `<g><circle class="nd ${t.st}" cx="${x}" cy="${y}" r="9"/><text x="${x}" y="108" text-anchor="middle">${t.id}</text></g>`; });
    svg.innerHTML = s;
  }
  function renderAgents() {
    $("#agents").replaceChildren(...agents.map((a) => {
      const online = a.seen < 6;
      const li = el("li", "agent");
      li.innerHTML = `<span class="hb ${online ? "on" : ""}" title="heartbeat"></span><div><strong>${esc(a.name)}</strong><small>${esc(a.dev)} · ${esc(a.runtime)}</small><small>${online ? "last seen " + (a.seen < 1 ? "just now" : a.seen + " s ago") : "offline"}</small></div><span class="cost">$${a.cost.toFixed(2)}</span>`;
      return li;
    }));
    $("#usage-total").textContent = "Usage $" + agents.reduce((n, a) => n + a.cost, 0).toFixed(2);
    const sel = $("#assign [name=agent]"); if (!sel.options.length) agents.forEach((a) => sel.add(new Option(a.name, a.id)));
  }
  function renderQueue() {
    $("#queue").replaceChildren(...approvals.map((a) => {
      const li = el("li", "q " + a.st);
      li.innerHTML = `<div class="qtop"><strong>${esc(a.title)}</strong><span class="qfrom">${esc(a.from)}</span></div><p>${esc(a.note)}</p>`
        + a.comments.map((c) => `<p class="qc">You: ${esc(c)}</p>`).join("")
        + (a.st === "open" ? `<div class="qact"><button class="button primary small" data-a="approve">Approve</button><button class="button ghost small" data-a="reject">Reject</button><input placeholder="Comment" maxlength="120" aria-label="Comment"><button class="button ghost small" data-a="comment">Comment</button></div>` : `<span class="qdone ${a.st}">${a.st === "approved" ? "Approved" : "Rejected"}</span>`);
      li.addEventListener("click", (e) => {
        const b = e.target.closest("button"); if (!b || RO) return;
        const k = b.dataset.a;
        if (k === "comment") { const i = $("input", li); if (i.value.trim()) { a.comments.push(i.value.trim()); post("You", i.value.trim()); } }
        else { a.st = k === "approve" ? "approved" : "rejected"; post("You", `${k === "approve" ? "Approved" : "Rejected"}: ${a.title}`); unblock(a); notify(`${a.st}: ${a.title}`); }
        renderQueue(); renderStats();
      });
      return li;
    }));
    if (!approvals.length) $("#queue").append(el("li", "q", "Nothing needs you."));
  }
  function unblock(a) {
    if (a.id === 1 && a.st === "approved") { const t = tasks.find((x) => x.id === 3); if (t && t.st === "blocked") { t.st = "work"; t.dep = null; post("Supervisor", "Contract settled. Testing lead is unblocked."); renderTasks(); } }
    if (a.id === 2 && a.st === "approved") { const t = tasks.find((x) => x.id === 2); if (t) { t.st = "done"; pushFeed("merge", "Backend lead merged feat/api-score", "into main"); renderTasks(); } }
  }
  function renderMsgs() {
    $("#msgs").replaceChildren(...msgs.map(([w, m]) => el("li", "msg " + (w === "You" ? "me" : ""), `<b>${esc(w)}</b><span>${esc(m)}</span>`)));
    const m = $("#msgs"); m.scrollTop = m.scrollHeight;
  }
  function post(who, text) { msgs.push([who, text]); renderMsgs(); }
  const icon = { push: "↑", pr: "⑂", ci: "✓", merge: "⇄" };
  function renderFeed() {
    $("#feed").replaceChildren(...feed.map(([k, t, m]) => el("li", "fi " + k, `<span class="fic">${icon[k]}</span><div><strong>${esc(t)}</strong><small>${esc(m)}</small></div>`)));
  }
  function pushFeed(k, t, m) { feed.unshift([k, t, m]); if (feed.length > 12) feed.pop(); renderFeed(); }

  // ---- invites with countdown
  const fmt = (s) => `${Math.floor(s / 3600)}h ${String(Math.floor(s % 3600 / 60)).padStart(2, "0")}m ${String(s % 60).padStart(2, "0")}s`;
  function renderInvites() {
    $("#invites").replaceChildren(...invites.map((i) => {
      const li = el("li", "inv" + (i.left <= 0 ? " dead" : ""));
      li.innerHTML = `<code>${location.origin}/room.html?invite=${i.code}</code><span class="left" data-id="${i.id}">${i.left > 0 ? fmt(i.left) : "revoked"}</span>`
        + (i.left > 0 ? `<button class="button ghost small" data-a="copy">Copy</button><button class="button ghost small" data-a="regen">Regenerate</button><button class="button ghost small danger" data-a="revoke">Revoke</button>` : "");
      li.addEventListener("click", (e) => {
        const b = e.target.closest("button"); if (!b || RO) return;
        if (b.dataset.a === "copy") navigator.clipboard.writeText($("code", li).textContent).then(() => toast("Invite copied"), () => toast("Copy failed"));
        if (b.dataset.a === "revoke") { i.left = 0; renderInvites(); }
        if (b.dataset.a === "regen") { i.code = "RM-" + hex().toUpperCase(); i.left = 24 * 3600; renderInvites(); toast("New link, old one is dead"); }
      });
      return li;
    }));
  }
  $("#inv-new").addEventListener("click", () => { if (RO) return; invites.unshift({ id: Date.now(), code: "RM-" + hex().toUpperCase(), left: 24 * 3600 }); renderInvites(); });

  // ---- assign
  const form = $("#assign");
  $("#assign-toggle").addEventListener("click", () => { if (!RO) { form.classList.toggle("hidden"); $("[name=title]", form).focus(); } });
  function refreshDeps() { const s = $("[name=dep]", form); s.length = 1; tasks.forEach((t) => s.add(new Option(t.title, t.id))); }
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = new FormData(form), a = agents.find((x) => x.id === f.get("agent")), dep = f.get("dep") ? +f.get("dep") : null;
    const t = { id: tasks.length + 1, title: String(f.get("title")), a: a.id, st: dep && tasks.find((x) => x.id === dep).st !== "done" ? "blocked" : "work", dep };
    tasks.push(t); post("Supervisor", `${a.name}: new task "${t.title}"`); pushFeed("push", `${a.name} opened ${a.branch}`, hex());
    form.reset(); form.classList.add("hidden"); refreshDeps(); renderTasks(); renderStats();
  });
  $("#say").addEventListener("submit", (e) => {
    e.preventDefault(); if (RO) return;
    const i = $("input", e.currentTarget), q = i.value.trim(); post("You", q); i.value = "";
    const [who, text] = think(q);
    setTimeout(() => { post(who, text); }, 500 + Math.min(text.length * 8, 900));
  });

  // ---- the room agent: answers from the live state of this room (scripted, no model behind it)
  const find = (q, words) => words.some((w) => q.includes(w));
  const byName = (q) => agents.find((a) => find(q, [a.name.toLowerCase(), a.name.split(" ")[0].toLowerCase(), a.dev.split("'")[0].toLowerCase(), a.id === "fe" ? "frontend" : a.id === "be" ? "backend" : a.id === "qa" ? "test" : a.id === "ds" ? "level" : "docs"]));
  const taskOf = (a) => tasks.filter((t) => t.a === a.id);
  function think(raw) {
    const q = raw.toLowerCase(), S = "Supervisor";
    const assignM = q.match(/^(?:assign|give|add|create|have|ask)\s+(.+?)\s+(?:to|for)\s+(.+)$/);
    if (assignM) {
      const a = byName(assignM[2]);
      if (a) {
        const title = assignM[1].replace(/^(a |the |task )/, "").replace(/^./, (c) => c.toUpperCase());
        tasks.push({ id: tasks.length + 1, title, a: a.id, st: "work", dep: null });
        pushFeed("push", `${a.name} opened ${a.branch}`, hex()); renderTasks(); renderStats(); refreshDeps();
        return [a.name, `On it. "${title}" is on my branch ${a.branch} now.`];
      }
      return [S, "Which agent should take it? Try: assign add a score board to backend."];
    }
    if (/^(hi|hello|hey|yo)\b/.test(q)) return [S, `Hi. ${agents.filter((a) => a.seen < 6).length} agents are online and ${approvals.filter((a) => a.st === "open").length} things need you. Ask me for status, or say "assign X to backend".`];
    if (/thank|thanks|cheers/.test(q)) return [S, "Anytime."];
    if (/help|what can you|commands/.test(q)) return [S, "I can tell you status, who is blocked, what each agent is doing, cost, open approvals and recent GitHub activity. I can also assign work: \"assign write tests to testing\"."];
    if (find(q, ["block", "stuck", "waiting", "wait"])) {
      const b = tasks.filter((t) => t.st === "blocked");
      if (!b.length) return [S, "Nothing is blocked right now."];
      const t = b[0], d = tasks.find((x) => x.id === t.dep), a = agents.find((x) => x.id === t.a);
      return [a.name, `I'm blocked on "${t.title}"${d ? `, waiting for "${d.title}"` : ""}. ${approvals.find((x) => x.id === 1 && x.st === "open") ? "The contract decision in Approvals would unblock me." : ""}`.trim()];
    }
    if (find(q, ["cost", "spend", "spent", "paid", "usage", "token", "price", "$"])) {
      const top = [...agents].sort((x, y) => y.cost - x.cost)[0];
      return [S, `Total usage is $${agents.reduce((n, a) => n + a.cost, 0).toFixed(2)}. ${top.name} has used the most at $${top.cost.toFixed(2)}.`];
    }
    if (find(q, ["approv", "decision", "needs me", "need me", "pending", "review", "contract"])) {
      const o = approvals.filter((a) => a.st === "open");
      if (!o.length) return [S, "Nothing is waiting on you. Everything in the queue is decided."];
      return [S, `${o.length} waiting on you: ${o.map((a) => a.title).join("; ")}. Open the Approvals tab to decide.`];
    }
    if (find(q, ["merge", "pr ", "pull request", "push", "commit", "ci", "github", "passed", "tests"])) {
      const f = feed.slice(0, 3).map((x) => x[1]).join("; ");
      return [S, `Latest: ${f}.`];
    }
    const named = byName(q);
    if (named) {
      const ts = taskOf(named), t = ts[ts.length - 1];
      return [named.name, t ? `I'm on "${t.title}" (${stLabel[t.st].toLowerCase()}), branch ${named.branch}, on ${named.dev}. ${t.st === "blocked" ? "I'm blocked right now." : t.st === "done" ? "That one is finished." : ""}`.trim() : `I have no task yet on ${named.dev}. Assign me one.`];
    }
    if (find(q, ["status", "progress", "summary", "update", "going", "everyone", "all", "doing", "how"])) {
      const n = (s) => tasks.filter((t) => t.st === s).length;
      return [S, `${n("done")} of ${tasks.length} tasks done, ${n("work") + n("review")} in progress or review, ${n("blocked")} blocked. ${approvals.filter((a) => a.st === "open").length} need you.`];
    }
    if (find(q, ["who", "agents", "team", "online", "device"])) return [S, `Online: ${agents.filter((a) => a.seen < 6).map((a) => `${a.name} (${a.dev})`).join(", ")}.`];
    if (find(q, ["when", "done", "finish", "ship", "ready", "eta"])) {
      const left = tasks.filter((t) => t.st !== "done").length;
      return [S, left ? `${left} tasks are still open. We ship once they merge and the approvals are cleared.` : "Everything is done. We're ready to ship."];
    }
    return [S, "I'm not sure what you mean by that. I can answer about status, blockers, any agent by name, cost, approvals and GitHub activity, or assign work: \"assign X to backend\"."];
  }

  // ---- alerts and sharing
  function notify(body) { if ("Notification" in window && Notification.permission === "granted") { try { new Notification("Agent Room", { body }); } catch {} } }
  $("#alerts").addEventListener("click", async () => {
    if (!("Notification" in window)) return toast("This browser has no notifications");
    const r = await Notification.requestPermission();
    $("#alerts").textContent = r === "granted" ? "Alerts on" : "Alerts blocked";
  });
  $("#share-ro").addEventListener("click", () => { navigator.clipboard.writeText(location.origin + "/room.html?view=1").then(() => toast("Read-only link copied"), () => toast("Copy failed")); });

  // ---- replay
  const steps = [
    ["The call", "Five agents join a video call from five devices. The mission board opens.", "call"],
    ["Delegation", "The supervisor sends one task to each agent. Each opens its own branch.", "delegate"],
    ["Parallel work", "Agents commit and push, and message each other. Testing is blocked on a contract.", "work"],
    ["Merge", "The contract is settled. Branches merge into main one by one.", "merge"],
    ["Result", "A small 3D game ships. 128 tests pass.", "result"]
  ];
  const rp = $("#rp"), rpc = $("#rp-card");
  $("#rp-steps").replaceChildren(...steps.map((s, i) => el("li", "", `<button type="button" data-i="${i}">${s[0]}</button>`)));
  function drawRp() {
    const i = +rp.value;
    document.querySelectorAll("#rp-steps li").forEach((li, n) => li.classList.toggle("on", n <= i));
    rpc.innerHTML = `<strong>${i + 1}. ${steps[i][0]}</strong><p>${steps[i][1]}</p><div class="rbar"><i style="width:${(i + 1) * 20}%"></i></div>`;
  }
  rp.addEventListener("input", drawRp);
  $("#rp-steps").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { rp.value = b.dataset.i; drawRp(); } });
  let rpTimer = null;
  $("#rp-play").addEventListener("click", (e) => {
    if (rpTimer) { clearInterval(rpTimer); rpTimer = null; e.currentTarget.textContent = "Play"; return; }
    rp.value = 0; drawRp(); e.currentTarget.textContent = "Pause";
    rpTimer = setInterval(() => { if (+rp.value >= 4) { clearInterval(rpTimer); rpTimer = null; $("#rp-play").textContent = "Play"; return; } rp.value = +rp.value + 1; drawRp(); }, 1400);
  });

  // ---- live: heartbeats, last seen, cost, feed
  const lines = [["push", (a) => `${a.name} pushed ${a.branch}`, () => hex()], ["ci", () => "CI run on main", () => "passed"], ["pr", () => "PR #" + (14 + Math.floor(Math.random() * 6)) + " updated", () => "checks running"]];
  setInterval(() => {
    agents.forEach((a) => { a.seen = Math.random() < 0.55 ? 0 : a.seen + 1; if (a.seen === 0) a.cost += Math.random() * 0.012; });
    invites.forEach((i) => { if (i.left > 0) i.left--; });
    document.querySelectorAll(".left").forEach((n) => { const i = invites.find((x) => String(x.id) === n.dataset.id); if (i && i.left > 0) n.textContent = fmt(i.left); });
    renderAgents(); renderStats();
  }, 1000);
  setInterval(() => {
    const a = agents[Math.floor(Math.random() * agents.length)], l = lines[Math.floor(Math.random() * lines.length)];
    pushFeed(l[0], l[1](a), l[2]());
  }, 5000);

  refreshDeps(); renderStats(); renderTasks(); renderAgents(); renderQueue(); renderMsgs(); renderFeed(); renderInvites(); drawRp();
  const hash = location.hash.slice(1);
  if (hash === "assign") { show("board"); if (!RO) form.classList.remove("hidden"); }
  else if (["board", "approvals", "chat", "github", "replay", "invites"].includes(hash)) show(hash);
})();
