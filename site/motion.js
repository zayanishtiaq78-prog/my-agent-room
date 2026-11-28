// Tabs for the room forms, plus light motion: the active row cycles through the
// example room, and the route line draws through the steps as you scroll.
(() => {
  const $ = (s, c = document) => c.querySelector(s);
  const $$ = (s, c = document) => [...c.querySelectorAll(s)];

  // tabs: Create / Open / Join show one form at a time
  const tabs = $$(".tab");
  function showTab(id) {
    tabs.forEach((t) => {
      const on = t.dataset.tab === id;
      t.classList.toggle("on", on);
      t.setAttribute("aria-selected", String(on));
    });
    $$(".enter-form").forEach((f) => f.classList.toggle("hidden", f.id !== id));
  }
  tabs.forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));
  $$("[data-tab-link]").forEach((a) =>
    a.addEventListener("click", (e) => {
      e.preventDefault();
      showTab(a.dataset.tabLink);
      $("#enter").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    })
  );
  if (new URLSearchParams(location.search).get("room")) showTab("join-device-form");

  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { document.documentElement.classList.remove("js"); return; }

  // reveal on enter
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
  }, { threshold: 0.12 });
  $$("[data-reveal]").forEach((el) => io.observe(el));

  // active row in the example room
  const rows = $$(".route .row");
  let at = 0;
  const mark = () => rows.forEach((r, i) => r.classList.toggle("active", i === at));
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
