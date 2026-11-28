// Shared by every page: light/dark theme and a Cmd/Ctrl+K command palette.
(() => {
  const root = document.documentElement;
  const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

  const apply = (t) => { root.dataset.theme = t; root.style.colorScheme = t; };
  apply(get("ar-theme") === "dark" ? "dark" : "light"); // light unless the visitor chose dark
  const toggleTheme = () => { const t = root.dataset.theme === "dark" ? "light" : "dark"; apply(t); set("ar-theme", t); };

  // the same set of pages in the top bar on every page, so it is easy to jump from the top
  const nav = document.querySelector(".topnav");
  if (nav) {
    const pages = [["/", "Home"], ["/#film", "See it run"], ["/room.html", "Sandbox"], ["/templates.html", "Templates"], ["/docs.html", "Docs"], ["/connect.html", "Connect agents"]];
    nav.querySelectorAll(":scope > a").forEach((a) => a.remove());
    const first = nav.firstChild;
    pages.forEach(([href, label]) => {
      const a = document.createElement("a");
      a.href = href; a.textContent = label;
      if (href === location.pathname || (href === "/" && location.pathname === "/index.html")) a.setAttribute("aria-current", "page");
      nav.insertBefore(a, first);
    });
  }
  // theme button + palette hint in the top bar
  if (nav) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "icon-btn"; b.id = "theme-toggle"; b.setAttribute("aria-label", "Toggle light and dark theme");
    b.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="10" cy="10" r="3.6"/><path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.3 4.3l1.4 1.4M14.3 14.3l1.4 1.4M4.3 15.7l1.4-1.4M14.3 5.7l1.4-1.4"/></svg>';
    b.addEventListener("click", toggleTheme);
    const k = document.createElement("button");
    k.type = "button"; k.className = "kbd-btn"; k.setAttribute("aria-label", "Open command palette");
    k.innerHTML = '<svg class="kbd-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg><kbd>Ctrl</kbd><kbd>K</kbd>';
    k.addEventListener("click", () => open());
    nav.append(k, b);
  }

  // palette
  const items = [
    { t: "Open the sandbox room", s: "No sign-up", go: "/room.html" },
    { t: "Assign a task", s: "Sandbox room", go: "/room.html#assign" },
    { t: "Open the approval queue", s: "Sandbox room", go: "/room.html#approvals" },
    { t: "Watch a mission replay", s: "Sandbox room", go: "/room.html#replay" },
    { t: "Mission templates", s: "Pre-fill a goal", go: "/templates.html" },
    { t: "Connector setup docs", s: "Mac, Windows, Linux", go: "/docs.html#setup" },
    { t: "Security: what each role can do", s: "Docs", go: "/docs.html#security" },
    { t: "Connect agents through a shared repo", s: "Page", go: "/connect.html" },
    { t: "Start a mission", s: "Home", go: "/#enter" },
    { t: "Toggle light / dark theme", s: "Theme", run: toggleTheme }
  ];
  let box, input, list, opener, at = 0, shown = items;
  function build() {
    box = document.createElement("div");
    box.className = "palette hidden";
    box.innerHTML = '<div class="pal-card" role="dialog" aria-modal="true" aria-label="Command palette"><input class="pal-input" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" aria-label="Command" placeholder="Type a command" autocomplete="off"><ul class="pal-list" id="pal-list" role="listbox" aria-label="Commands"></ul></div>';
    document.body.append(box);
    input = box.querySelector("input"); list = box.querySelector("ul");
    box.addEventListener("click", (e) => { if (e.target === box) close(); });
    // focus trap: the input is the only tab stop in the dialog, so Tab stays on it
    box.addEventListener("keydown", (e) => {
      if (e.key === "Tab") { e.preventDefault(); input.focus(); }
      else if (e.key === "Escape") { e.preventDefault(); close(); }
    });
    input.addEventListener("input", () => { const q = input.value.toLowerCase(); shown = items.filter((i) => (i.t + i.s).toLowerCase().includes(q)); at = 0; draw(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { at = Math.min(shown.length - 1, at + 1); draw(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { at = Math.max(0, at - 1); draw(); e.preventDefault(); }
      else if (e.key === "Enter") { choose(shown[at]); }
    });
  }
  function draw() {
    list.replaceChildren(...shown.map((i, n) => {
      const li = document.createElement("li");
      li.className = n === at ? "on" : "";
      li.id = "pal-opt-" + n;
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", n === at ? "true" : "false");
      li.innerHTML = `<span>${i.t}</span><small>${i.s}</small>`;
      li.addEventListener("click", () => choose(i));
      return li;
    }));
    if (shown.length) input.setAttribute("aria-activedescendant", "pal-opt-" + at); else input.removeAttribute("aria-activedescendant");
    const on = list.children[at]; if (on && on.scrollIntoView) on.scrollIntoView({ block: "nearest" });
  }
  function choose(i) { if (!i) return; close(); if (i.run) i.run(); else location.href = i.go; }
  function open() { opener = document.activeElement; if (!box) build(); input.value = ""; shown = items; at = 0; draw(); box.classList.remove("hidden"); input.focus(); }
  function close() {
    if (!box || box.classList.contains("hidden")) return;
    box.classList.add("hidden");
    if (opener && opener.focus && document.contains(opener)) opener.focus(); // put focus back where it was
    opener = null;
  }
  addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); box && !box.classList.contains("hidden") ? close() : open(); }
  });
})();
