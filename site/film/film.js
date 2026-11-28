// "See a mission run": one GSAP master timeline. All text/status state is derived from the
// playhead time (renderState), so scrubbing and replaying always land on the right frame.
(() => {
  const stage = document.getElementById("stage");
  if (!stage || !window.gsap) return;
  gsap.ticker.lagSmoothing(0);
  const $ = (s, c = stage) => c.querySelector(s);
  
  const ICON = {
    board: '<svg viewBox="0 0 20 20"><rect x="3" y="4" width="14" height="12" rx="2"/><path d="M7 8h6M7 12h4"/></svg>',
    fe: '<svg viewBox="0 0 20 20"><path d="m7 6-4 4 4 4M13 6l4 4-4 4"/></svg>',
    be: '<svg viewBox="0 0 20 20"><circle cx="6" cy="4.5" r="1.8"/><circle cx="6" cy="15.5" r="1.8"/><circle cx="14" cy="8" r="1.8"/><path d="M6 6.3v7.4M14 9.8c0 3-8 1.6-8 3.9"/></svg>',
    qa: '<svg viewBox="0 0 20 20"><path d="M8 3h4M9 3v5l-4.5 7.5A1 1 0 0 0 5.4 17h9.2a1 1 0 0 0 .9-1.5L11 8V3M6.5 12.5h7"/></svg>',
    ds: '<svg viewBox="0 0 20 20"><path d="M10 3 3 7l7 4 7-4zM3 11l7 4 7-4"/></svg>',
    dc: '<svg viewBox="0 0 20 20"><path d="M5 3h7l3 3v11H5zM12 3v3h3M8 10h4M8 13h4"/></svg>'
  };
  const A = [
    { id: "fe", name: "Frontend lead", device: "Maya's MacBook", color: "#6fd3e3", task: "Game scene and camera", branch: "feat/game-scene", hash: "7a1d9f8", file: "src/scene.ts", msg: "add island and camera", push: 18.5, merge: 28.5, drop: 8.0 },
    { id: "be", name: "Backend lead", device: "Studio PC", color: "#7ddba3", task: "Score API and events", branch: "feat/api-score", hash: "c4b8e1d", file: "api/score.ts", msg: "score endpoint", push: 21.0, merge: 29.4, drop: 9.9 },
    { id: "qa", name: "Testing lead", device: "Linux box", color: "#f2bd55", task: "Collision and timer tests", branch: "test/e2e-suite", hash: "d2f6a70", file: "e2e/timer.spec.ts", msg: "timer and collisions", push: 26.4, merge: 31.2, drop: 11.8 },
    { id: "ds", name: "Level designer", device: "Ben's laptop", color: "#f08a6a", task: "Island layout and cubes", branch: "design/island-v2", hash: "91ae3c2", file: "levels/island.json", msg: "island layout v2", push: 22.5, merge: 30.3, drop: 13.7 },
    { id: "dc", name: "Docs lead", device: "Priya's laptop", color: "#d9d6cf", task: "README and release notes", branch: "docs/readme", hash: "5be07d4", file: "README.md", msg: "write release notes", push: 23.5, merge: 32.1, drop: 15.6 }
  ];
  const byId = Object.fromEntries(A.map((a) => [a.id, a]));
  const JOIN = [0.3, 0.9, 1.4, 1.9, 2.4, 2.9];
  const CHIPS = [
    { t: 17.0, from: "be", to: "fe", text: "event schema posted in /shared" },
    { t: 18.6, from: "fe", to: "qa", text: "pushed feat/game-scene @ 7a1d9f8" },
    { t: 20.0, from: "qa", to: "be", text: "needs the POST /score contract" },
    { t: 21.1, from: "be", to: "qa", text: "pushed feat/api-score @ c4b8e1d" },
    { t: 22.6, from: "ds", to: "fe", text: "pushed design/island-v2 @ 91ae3c2" },
    { t: 23.6, from: "dc", to: "be", text: "PR #14 opened" },
    { t: 24.6, from: "qa", to: "board", text: "blocked: flaky timer test" },
    { t: 26.5, from: "qa", to: "fe", text: "pushed test/e2e-suite @ d2f6a70" }
  ];
  const TRANSCRIPT_T = { call: 0, delegate: 6, work: 16, merge: 28, result: 34 };
  const END = 54;
  const SPEED = 2.2; // the whole film runs in about 25 s
  let loopTimer = 0;

  // ---- build the DOM
  const grid = $(".grid");
  const tiles = {};
  const mk = (id, html, cls) => {
    const el = document.createElement("div");
    el.className = "tile " + (cls || "");
    el.dataset.id = id;
    el.innerHTML = html;
    grid.appendChild(el);
    tiles[id] = el;
    return el;
  };
  mk("board", `<div class="tile-top"><span class="avatar">${ICON.board}</span><div class="tile-name"><b>Mission board</b><small>Shared by every agent</small></div><span class="pill idle">Live</span></div>
    <div class="goal">Ship the hackathon build</div><ul class="tasks">${A.map((a) => `<li data-t="${a.id}" style="--tc:${a.color}"><i></i>${a.task}</li>`).join("")}</ul>`, "board");
  A.forEach((a) => {
    const el = mk(a.id, `<div class="tile-top"><span class="avatar">${ICON[a.id]}</span><div class="tile-name"><b>${a.name}</b><small>${a.device}</small></div><span class="pill idle">Waiting</span></div>
      <div class="task-line"></div><div class="term"></div><div class="bar"><i></i></div>`);
    el.style.setProperty("--tc", a.color);
  });
  const cursor = document.createElement("div");
  cursor.className = "cursor";
  cursor.innerHTML = '<svg viewBox="0 0 22 22"><path d="M3 2v15l4-4 3 7 3-1.4-3-6.6H16z" fill="#fff" stroke="#111" stroke-width="1.3" stroke-linejoin="round"/></svg><span>Supervisor</span>';
  stage.appendChild(cursor);
  const cards = A.map((a) => {
    const c = document.createElement("div");
    c.className = "taskcard";
    c.textContent = a.task;
    stage.appendChild(c);
    return c;
  });
  const chips = CHIPS.map((c) => {
    const el = document.createElement("div");
    el.className = "chip";
    el.textContent = c.text;
    el.style.borderLeft = `3px solid ${(byId[c.from] || { color: "#f2f0eb" }).color}`;
    stage.appendChild(el);
    return el;
  });

  // commit graph
  const svg = $(".graph");
  const NS = "http://www.w3.org/2000/svg";
  const gy = 62;
  const mkSvg = (tag, attrs, parent = svg) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); parent.appendChild(e); return e; };
  mkSvg("path", { class: "main", d: `M16 ${gy}H984` });
  const g = {};
  A.forEach((a, i) => {
    const fx = 90 + i * 70, mx = 560 + i * 80, y = 8 + i * 9;
    const px = fx + (mx - fx) * 0.45;
    a.px = px;
    const br = mkSvg("path", { class: "br", stroke: a.color, pathLength: 1, d: `M${fx} ${gy}C${fx + 16} ${gy} ${fx + 16} ${y} ${fx + 36} ${y}H${mx - 36}`, "stroke-dasharray": 1, "stroke-dashoffset": 1 });
    const mg = mkSvg("path", { class: "br", stroke: a.color, pathLength: 1, d: `M${mx - 36} ${y}C${mx - 16} ${y} ${mx - 16} ${gy} ${mx} ${gy}`, "stroke-dasharray": 1, "stroke-dashoffset": 1 });
    const fork = mkSvg("circle", { cx: fx, cy: gy, r: 4, fill: a.color, opacity: 0 });
    const dot = mkSvg("circle", { cx: px, cy: y, r: 5, fill: a.color, opacity: 0 });
    const lab = mkSvg("text", { x: px + 8, y: y - 5, opacity: 0 });
    lab.textContent = a.hash;
    const mdot = mkSvg("circle", { cx: mx, cy: gy, r: 4, fill: a.color, opacity: 0 });
    g[a.id] = { br, mg, fork, dot, lab, mdot };
  });

  // game + chat shells exist in the markup
  const howto = $(".howto");
  const chat = $(".chat");
  const chatBtn = $(".chat-btn");
  const timeEl = $(".time");

  // ---- geometry helpers (relative to the stage)
  const center = (el) => {
    const s = stage.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { x: r.left - s.left + r.width / 2, y: r.top - s.top + r.height / 2 };
  };
  const cx = (id) => () => center(tiles[id]).x;
  const cy = (id) => () => center(tiles[id]).y;

  // ---- derived state, a pure function of the playhead time
  const pad = (n) => String(n).padStart(2, "0");
  function stateAt(t) {
    const st = {};
    A.forEach((a, i) => {
      let pill = ["idle", "Waiting"], lines = [], task = "", prog = 0, speak = false;
      if (t >= JOIN[i + 1]) pill = ["idle", "Online"];
      if (t >= a.drop) { task = a.task; pill = ["live", "Working"]; lines = [`$ git checkout -b ${a.branch}`]; speak = t < a.drop + 1.2; }
      if (t >= 17 + i * 0.4) lines = [lines[0], `edit ${a.file}`];
      if (t >= a.push - 0.8) lines = [lines[0], lines[1], `$ git commit -m "${a.msg}"`];
      if (t >= a.push) { lines = [lines[0], lines[1], lines[2], `$ git push origin ${a.branch}`]; speak = t < a.push + 1; }
      if (t >= a.push + 0.6) lines.push(`ok pushed @ ${a.hash}`);
      if (a.id === "qa" && t >= 24.5 && t < 26.2) { pill = ["attn", "Needs you"]; speak = true; }
      if (t >= a.merge) pill = ["merge", "Ready to merge"];
      if (t >= a.merge + 0.8) pill = ["done", "Merged"];
      if (t >= a.drop) prog = Math.min(1, (t - a.drop) / (a.push - a.drop + 0.5));
      st[a.id] = { pill, lines, task, prog, speak };
    });
    return st;
  }
  const PILL = { idle: "idle", live: "live", attn: "attn", merge: "merge", done: "done" };
  const PILLSVG = {
    live: '<i class="spin"></i>',
    attn: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M8 5v3.5M8 11v.01"/></svg>',
    merge: '<svg viewBox="0 0 16 16"><circle cx="4" cy="3.5" r="1.5"/><circle cx="4" cy="12.5" r="1.5"/><circle cx="12" cy="9" r="1.5"/><path d="M4 5v6M12 10.5c0 2.5-8 1-8 3"/></svg>',
    done: '<svg viewBox="0 0 16 16"><path d="m3.5 8.5 3 3 6-7"/></svg>'
  };
  let lastKey = "";
  let now = 0;
  function renderState(t) {
    now = t;
    const st = stateAt(t);
    const key = JSON.stringify(st) + (t >= 0.3) + (t >= 5);
    if (key !== lastKey) {
      lastKey = key;
      A.forEach((a) => {
        const s = st[a.id], el = tiles[a.id];
        const pill = $(".pill", el);
        pill.className = "pill " + PILL[s.pill[0]];
        pill.innerHTML = (PILLSVG[s.pill[0]] || "") + s.pill[1];
        $(".task-line", el).textContent = s.task;
        $(".term", el).innerHTML = s.lines.map((l, i) => `<div class="${l.startsWith("ok") ? "ok" : ""}${i === s.lines.length - 1 && !l.startsWith("ok") && s.pill[0] === "live" ? " cur" : ""}">${l}</div>`).join("");
        el.classList.toggle("speak", s.speak);
        const li = $(`.tasks li[data-t="${a.id}"]`, tiles.board);
        li.classList.toggle("sent", t >= a.drop);
        li.classList.toggle("merged", s.pill[1] === "Merged");
      });
      renderChat();
    }
    A.forEach((a) => { $(".bar i", tiles[a.id]).style.width = (st[a.id].prog * 100).toFixed(1) + "%"; });
    const sec = Math.floor(t);
    timeEl.textContent = `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`;
    const scene = t >= 34 ? "result" : t >= 28 ? "merge" : t >= 16 ? "work" : t >= 6 ? "delegate" : "call";
    document.querySelectorAll(".scene").forEach((b) => b.setAttribute("aria-current", String(b.dataset.scene === scene)));
    renderHowto(t);
  }

  // ---- the master timeline
  let tl;
  function build() {
    const prog = tl ? tl.time() : 0;
    if (tl) tl.kill();
    gsap.set([cursor, ...cards, ...chips], { clearProps: "all" });
    gsap.set(cursor, { opacity: 0, x: 0, y: 0 });
    tl = gsap.timeline({ paused: true, defaults: { ease: "power2.out" }, onUpdate: () => renderState(tl.time()), onComplete: loopLater });
    tl.timeScale(SPEED);

    // scene 1: the call
    const order = ["board", ...A.map((a) => a.id)];
    order.forEach((id, i) => tl.fromTo(tiles[id], { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.5 }, JOIN[i]));
    tl.fromTo(cursor, { opacity: 0, x: () => center(stage).x, y: () => center(stage).y + 80 }, { opacity: 1, duration: 0.4 }, 4);
    tl.to(cursor, { x: () => center(tiles.board).x + 30, y: () => center(tiles.board).y + 20, duration: 1.4, ease: "power1.inOut" }, 4.3);

    // scene 2: delegation, the cursor drags a card from the board to each agent
    A.forEach((a, i) => {
      const t0 = a.drop - 1.5;
      const card = cards[i];
      tl.to(cursor, { x: () => center(tiles.board).x + 30, y: () => center(tiles.board).y + 20, duration: 0.5, ease: "power2.inOut" }, t0);
      tl.fromTo(card, { opacity: 0, x: () => center(tiles.board).x - 20, y: () => center(tiles.board).y - 10, scale: 0.9 }, { opacity: 1, scale: 1, duration: 0.2 }, t0 + 0.5);
      tl.to(card, { x: () => center(tiles[a.id]).x - 20, y: () => center(tiles[a.id]).y - 10, duration: 0.8, ease: "power2.inOut" }, t0 + 0.7);
      tl.to(cursor, { x: () => center(tiles[a.id]).x, y: () => center(tiles[a.id]).y, duration: 0.8, ease: "power2.inOut" }, t0 + 0.7);
      tl.to(card, { opacity: 0, scale: 0.8, duration: 0.2 }, a.drop + 0.05); // each card rests a beat on its agent
    });

    // scene 3: parallel work, chips fly between tiles
    CHIPS.forEach((c, i) => {
      const from = () => center(tiles[c.from]), to = () => center(tiles[c.to]);
      tl.fromTo(chips[i], { opacity: 0, x: () => from().x - 40, y: () => from().y }, { opacity: 1, duration: 0.2 }, c.t);
      tl.to(chips[i], { x: () => to().x - 40, y: () => to().y, duration: 1.0, ease: "power2.inOut" }, c.t);
      tl.to(chips[i], { opacity: 0, duration: 0.25 }, c.t + 1.0);
    });
    // supervisor resolves the blocker
    tl.to(cursor, { x: () => center(tiles.qa).x + 40, y: () => center(tiles.qa).y + 30, duration: 0.9, ease: "power2.inOut" }, 24.6);
    tl.to(cursor, { scale: 0.85, duration: 0.1, yoyo: true, repeat: 1, repeatDelay: 0.05 }, 25.8);
    tl.to(cursor, { x: () => center(tiles.board).x + 30, y: () => center(tiles.board).y + 20, duration: 1.0, ease: "power2.inOut" }, 26.4);

    // commit graph
    A.forEach((a) => {
      const k = g[a.id];
      tl.set(k.fork, { opacity: 1 }, a.drop);
      tl.to(k.br, { attr: { "stroke-dashoffset": 0 }, duration: a.push - a.drop, ease: "none" }, a.drop);
      tl.set([k.dot, k.lab], { opacity: 1 }, a.push);
      tl.to(k.mg, { attr: { "stroke-dashoffset": 0 }, duration: 0.7, ease: "power2.inOut" }, a.merge);
      tl.set(k.mdot, { opacity: 1 }, a.merge + 0.7);
    });

    // scene 4 to 5: tiles collapse into the result
    A.concat([{ id: "board" }]).forEach((a, i) => tl.to(tiles[a.id], { opacity: 0, scale: 0.94, duration: 0.5 }, 33 + i * 0.12));
    tl.to(cursor, { opacity: 0, duration: 0.4 }, 33.2);
    tl.fromTo(howto, { opacity: 0, scale: 0.97 }, { opacity: 1, scale: 1, duration: 0.8, ease: "power2.out" }, 34);
    tl.fromTo(chatBtn, { scale: 1 }, { scale: 1.1, duration: 0.25, yoyo: true, repeat: 1 }, 52.5);
    tl.to({}, { duration: END - 36.5 }, 36.5);

    tl.seek(Math.min(prog, END), true);
    renderState(tl.time());
    tl.eventCallback("onUpdate", () => renderState(tl.time()));
  }

  // ---- how to start: the last scene, drawn from the playhead like everything else
  const HOW_BEAT = 5.2, HOW_AT = 34;
  const hp = [...howto.querySelectorAll(".hpane")], hs = [...howto.querySelectorAll(".hsteps li")];
  const f1 = $(".f1", howto), f2 = $(".f2", howto), cap = $("#hcap");
  const T1 = "Ship the hackathon build", T2 = "your-org/your-repo";
  const TERM = ["$ git clone git@github.com:your-org/your-repo.git", "$ AGENT_ROOM_ID=7f3a AGENT_ROOM_DEVICE_TOKEN=... \\", "  pnpm dev:node   # one command, then it connects"];
  const CAPS = ["Type the goal and your GitHub repo, then press Make a room.", "Copy the link and send it to each teammate.", "Each teammate opens it and pastes one command. Their agent appears in the room.", "When an agent needs a decision, you approve or reject it. Nothing merges without you."];
  const cut = (s, p) => s.slice(0, Math.ceil(s.length * Math.min(1, Math.max(0, p))));
  function renderHowto(t) {
    if (t < HOW_AT) return;
    const b = Math.min(3, Math.floor((t - HOW_AT) / HOW_BEAT)), p = ((t - HOW_AT) - b * HOW_BEAT) / HOW_BEAT;
    hp.forEach((x, i) => x.classList.toggle("on", i === b));
    hs.forEach((x, i) => { x.classList.toggle("on", i === b); x.classList.toggle("done", i < b); });
    cap.textContent = CAPS[b];
    const press = (el, on) => el.classList.toggle("press", on);
    f1.textContent = b === 0 ? cut(T1, p / 0.4) : T1;
    f2.textContent = b === 0 ? cut(T2, (p - 0.4) / 0.3) : T2;
    f1.parentNode.classList.toggle("typing", b === 0 && p < 0.4);
    f2.parentNode.classList.toggle("typing", b === 0 && p >= 0.4 && p < 0.7);
    press($("#hb1"), b === 0 && p > 0.82);
    press($("#hb2"), b === 1 && p > 0.45);
    $("#hb2").textContent = b === 1 && p > 0.45 ? "Copied" : "Copy link";
    [0, 1, 2].forEach((i) => { $(".l" + (i + 1), howto).textContent = b === 2 ? cut(TERM[i], (p - i * 0.18) / 0.2) : b > 2 ? TERM[i] : ""; });
    $(".r1", howto).classList.toggle("on", b > 2 || (b === 2 && p > 0.65));
    $(".r2", howto).classList.toggle("on", b > 2 || (b === 2 && p > 0.82));
    press($("#hb4"), b === 3 && p > 0.5 && p < 0.7);
    $("#hdone").classList.toggle("on", b === 3 && p > 0.7);
  }

  // ---- chat
  const sumEl = $(".summ"), thread = $(".thread"), form = $(".chat form"), input = $(".chat input");
  const extra = [];
  const REPLY = [
    [/merge|ship|ready|done/, ["fe", "Both branches are merged into main. Only docs are left."]],
    [/test|qa|bug|flaky|block/, ["qa", "The timer test was flaky. I pinned the clock and it passes now."]],
    [/api|score|backend/, ["be", "POST /score is live on feat/api-score @ c4b8e1d."]],
    [/doc|readme|note/, ["dc", "README and release notes are on docs/readme, ready for review."]],
    [/level|island|design|cube/, ["ds", "The island layout is final. Five cubes, one per task."]],
    [/help|what|status|who/, ["fe", "Five agents on five devices. Everything is merged. Scroll to the last scene for how to start your own."]]
  ];
  function msgHTML(name, color, text, me) {
    return `<div class="msg ${me ? "me" : ""}" style="--tc:${color}"><b>${name}</b><p>${text}</p></div>`;
  }
  function renderChat() {
    if (!chat.classList.contains("open")) return;
    const st = stateAt(now);
    sumEl.innerHTML = A.map((a) => `<div class="sum" style="--tc:${a.color}"><i></i><b>${a.name}</b><em>${st[a.id].pill[1]}</em><small>${a.branch} · ${now >= a.push ? "@ " + a.hash : "no commits yet"}</small></div>`).join("");
    const seen = CHIPS.filter((c) => c.t <= now);
    const nameOf = (id) => (byId[id] ? byId[id].name : "Mission board");
    thread.innerHTML = seen.map((c) => msgHTML(nameOf(c.from), (byId[c.from] || { color: "#f2f0eb" }).color, `${c.text}`)).join("")
      + extra.map((m) => msgHTML(m.name, m.color, m.text, m.me)).join("")
      || '<div class="msg"><p>No messages yet. The agents start talking once work begins.</p></div>';
    thread.scrollTop = thread.scrollHeight;
  }
  let opener = null;
  function openChat() { poke(); opener = document.activeElement; chat.classList.add("open"); chatBtn.setAttribute("aria-expanded", "true"); renderChat(); input.focus(); }
  function closeChat() { chat.classList.remove("open"); chatBtn.setAttribute("aria-expanded", "false"); if (opener) opener.focus(); }
  chatBtn.addEventListener("click", () => (chat.classList.contains("open") ? closeChat() : openChat()));
  $(".chat-x").addEventListener("click", closeChat);
  chat.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closeChat(); return; }
    if (e.key === "Tab") {
      const f = [...chat.querySelectorAll("button, input")];
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    extra.push({ name: "You", color: "#f2f0eb", text: text.replace(/</g, "&lt;"), me: true });
    const hit = REPLY.find(([re]) => re.test(text.toLowerCase()));
    const [id, reply] = hit ? hit[1] : (/\b(who|what|status|doing|progress|summary)\b/.test(text.toLowerCase()) ? ["fe", "Frontend is merged, backend is ready to merge, testing is blocked on the score contract, design and docs are working."] : ["fe", "I can only answer about this example mission: status, who is blocked, pushes and merges. Open the sandbox room to ask for more."]);
    extra.push({ name: byId[id].name, color: byId[id].color, text: reply });
    renderChat();
  });
  document.addEventListener("click", (e) => { if (chat.classList.contains("open") && !chat.contains(e.target) && !chatBtn.contains(e.target) && stage.contains(e.target)) closeChat(); });

  // the film loops forever on its own; a restart waits while someone is using the chat
  let lastTouch = 0, visible = false;
  const poke = () => { lastTouch = Date.now(); };
  stage.addEventListener("pointerdown", poke);
  stage.addEventListener("keydown", poke);
  function loopLater() {
    clearTimeout(loopTimer);
    loopTimer = setTimeout(function again() {
      const busy = Date.now() - lastTouch < 12000 || chat.classList.contains("open");
      if (!visible || busy) { loopTimer = setTimeout(again, 1000); return; }
      tl.pause(0); renderState(0); tl.play();
    }, 8000);
  }

  // ---- autoplay: runs whenever the film is on screen
  const play = () => { if (tl.time() >= END - 0.05) return; tl.play(); };
  document.querySelectorAll(".scene").forEach((b) => b.addEventListener("click", () => {
    clearTimeout(loopTimer);
    tl.pause(TRANSCRIPT_T[b.dataset.scene]);
    renderState(tl.time());
    tl.play();
  }));
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible) play(); else tl.pause();
  }, { threshold: 0.25 }).observe(stage);
  let rt;
  addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(build, 200); });

  build();
})();
