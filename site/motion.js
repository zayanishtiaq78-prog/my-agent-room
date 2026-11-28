// Tabs for the room forms, plus light motion: the active row cycles through the
// example room, and the route line draws through the steps as you scroll.
(() => {
  const $ = (s, c = document) => c.querySelector(s);
  const $$ = (s, c = document) => [...c.querySelectorAll(s)];

  // tabs: Create / Open / Join show one form at a time
  const tabs = $$(".tab");
  function showTab(id) {
    const next = document.getElementById(id);
    if (next) { next.classList.remove("swap"); void next.offsetWidth; next.classList.add("swap"); }
    tabs.forEach((t) => {
      const on = t.dataset.tab === id;
      t.classList.toggle("on", on);
      t.setAttribute("aria-selected", String(on));
    });
    $$(".enter-form").forEach((f) => f.classList.toggle("hidden", f.id !== id));
  }
  const focusField = (formId, name) => {
    const f = document.querySelector(`#${formId} [name="${name}"]`);
    if (f) f.focus({ preventScroll: true });
  };
  tabs.forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));
  $$("[data-tab-link]").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      const id = a.dataset.tabLink;
      showTab(id);
      $("#enter").scrollIntoView({ behavior: "smooth" });
      // Start a mission lands on Mission goal, Join a teammate on Room ID
      focusField(id, id === "create-room-form" ? "goal" : "roomId");
    })
  );
  if (new URLSearchParams(location.search).get("room")) showTab("join-device-form");
  // a template link pre-fills the mission goal
  const tplGoal = new URLSearchParams(location.search).get("goal");
  if (tplGoal) { const g = $('#create-room-form [name="goal"]'); if (g) g.value = tplGoal; }

  // assign a demo task: flash the destination card, then leave the new state in place
  const assign = $("#try-assign");
  if (assign) {
    assign.addEventListener("click", () => {
      const dest = $("#try-dest");
      dest.classList.add("hit");
      setTimeout(() => dest.classList.remove("hit"), 250);
      $("#try-task").textContent = dest.dataset.title;
      const st = $("#try-status");
      st.textContent = "Assigned";
      st.classList.add("done");
      assign.disabled = true;
      assign.textContent = "Task assigned";
    });
  }

  // the slogan types itself when the page opens
  const h1 = $(".hero h1");
  if (h1) {
    const lines = $$(".ln > span", h1);
    // the real slogan stays in a visually hidden span; only the aria-hidden copy is typed
    const real = document.createElement("span");
    real.className = "sr-only";
    real.textContent = lines.map((l) => l.textContent).join(" ");
    h1.prepend(real);
    const chars = [];
    lines.forEach((l) => {
      const text = l.textContent;
      l.setAttribute("aria-hidden", "true");
      l.textContent = "";
      for (const c of text) { const s = document.createElement("span"); s.className = "ch"; s.textContent = c; l.appendChild(s); chars.push(s); }
    });
    const caret = document.createElement("i");
    caret.className = "tcaret";
    caret.setAttribute("aria-hidden", "true");
    let n = 0, words = 0;
    chars[0].before(caret);
    setTimeout(function type() {
      if (n >= chars.length) return;
      const cur = chars[n], nxt = chars[n + 1];
      cur.classList.add("on");
      cur.after(caret);
      n++;
      let wait = cur.textContent === " " ? 20 : 28 + Math.random() * 22;
      // a word ends at a space, at the end of a line, or at the end of the slogan
      if (cur.textContent !== " " && (!nxt || nxt.textContent === " " || nxt.parentNode !== cur.parentNode)) {
        words++;
        if (words % 2 === 0) wait = 250; // pause after every second word
      }
      setTimeout(type, wait);
    }, 400);
  }

  // cards inside each section draw in one after another
  $$(".guide-steps li, .access-guide article, .access-guide aside").forEach((el, i) => {
    el.classList.add("stagger");
    el.style.transitionDelay = `${(i % 4) * 60}ms`;
  });

  // sections wipe in well before you reach them, and anything you have already passed (or jumped over)
  // is shown at once, so scrolling in either direction never shows an empty gap
  const pending = $$("[data-reveal]");
  let revealQueued = false;
  function revealNear() {
    revealQueued = false;
    for (let i = pending.length - 1; i >= 0; i--) {
      if (pending[i].getBoundingClientRect().top < innerHeight * 2.5) {
        const el = pending[i];
        el.classList.add("in"); pending.splice(i, 1);
        // once the wipe has finished, remove the mask and clip so scrolling does not repaint them
        setTimeout(() => { el.classList.add("done"); el.querySelectorAll(".stagger").forEach((s) => s.classList.add("done")); }, 1100);
      }
    }
  }
  const queueReveal = () => { if (!revealQueued) { revealQueued = true; requestAnimationFrame(revealNear); } };
  addEventListener("scroll", queueReveal, { passive: true });
  addEventListener("resize", queueReveal);
  addEventListener("hashchange", queueReveal);
  revealNear();

  // top scroll progress bar
  const bar = $(".progress i");
  if (bar) {
    const upd = () => { const h = document.documentElement; bar.style.transform = `scaleX(${(scrollY / Math.max(1, h.scrollHeight - innerHeight)).toFixed(4)})`; };
    addEventListener("scroll", () => requestAnimationFrame(upd), { passive: true });
    addEventListener("resize", upd);
    upd();
  }

  // the example room leans a little toward the pointer
  const room = $(".room");
  if (room && matchMedia("(hover: hover)").matches) {
    room.addEventListener("pointermove", (e) => {
      const r = room.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      room.style.transform = `perspective(900px) rotateY(${(x * 4).toFixed(2)}deg) rotateX(${(-y * 4).toFixed(2)}deg)`;
    });
    room.addEventListener("pointerleave", () => { room.style.transform = ""; });
  }

  // active row in the example room
  const rows = $$(".route .row");
  let at = 0;
  let lastUpdate = Date.now();
  const hex = () => [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 7);
  const mark = () => {
    rows.forEach((r, i) => r.classList.toggle("active", i === at));
    const br = $(".branch", rows[at]);
    if (br) { br.textContent = br.textContent.replace(/@ \w+/, "@ " + hex()); br.classList.remove("flash"); void br.offsetWidth; br.classList.add("flash"); }
    lastUpdate = Date.now();
  };
  const age = $("#age");
  setInterval(() => { if (age) { const s = Math.floor((Date.now() - lastUpdate) / 1000); age.textContent = s < 1 ? "updated now" : `updated ${s} s ago`; } }, 500);

  // "right now" line types itself, erases, and moves on
  const now = $("#now-text");
  if (now) {
    const lines = ["pushing feat/ui-refine", "opening PR #14", "merging into main", "running the e2e suite", "waiting on you for one decision", "assigning the next task"];
    let li = 0, ci = 0, del = false;
    (function tick() {
      const text = lines[li];
      ci += del ? -1 : 1;
      now.textContent = text.slice(0, ci);
      let wait = del ? 25 : 55;
      if (!del && ci === text.length) { del = true; wait = 1600; }
      else if (del && ci === 0) { del = false; li = (li + 1) % lines.length; wait = 350; }
      setTimeout(tick, wait);
    })();
  }
  if (rows.length) {
    setTimeout(mark, 900);
    setInterval(() => { if (!document.hidden) { at = (at + 1) % rows.length; mark(); } }, 2200);
  }

  // route line through the steps, driven by scroll
  const steps = $(".guide-steps");
  const items = steps ? $$("li", steps) : [];
  let ticking = false;
  function update() {
    ticking = false;
    if (!steps) return;
    const r = steps.getBoundingClientRect();
    const p = Math.min(1, Math.max(0, (innerHeight * 0.85 - r.top) / (innerHeight * 0.45)));
    steps.style.setProperty("--p", p.toFixed(3));
    items.forEach((li, i) => li.classList.toggle("on", p >= (i + 0.35) / items.length));
  }
  addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  addEventListener("resize", update);
  update();
})();
