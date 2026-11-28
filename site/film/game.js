// The "result" of the film: a very small 3D game. Roll the ball, collect one cube per agent task.
// Exposes window.AgentGame = { init, start, stop, reset }.
(() => {
  const ISLAND = 6;
  const TIME = 30;
  let items = [];
  let renderer, scene, camera, ball, cubes = [], ro;
  let raf = 0, running = false, last = 0, left = TIME, over = false, failed = false, started = false;
  const pos = { x: 0, z: 0, y: 0.6 }, vel = { x: 0, z: 0 };
  const keys = {};
  let drag = null;
  const got = new Set();
  const $ = (id) => document.getElementById(id);

  function hud() {
    $("game-timer").textContent = `0:${String(Math.ceil(left)).padStart(2, "0")}`;
    $("game-items").innerHTML = items
      .map((it, i) => `<span class="${got.has(i) ? "got" : ""}" style="--c:${it.color}">${it.name}</span>`).join("");
  }

  function message(text, again) {
    const el = $("game-msg");
    el.hidden = !text;
    if (!text) return;
    $("game-msg-text").textContent = text;
    $("game-again").hidden = !again;
  }

  function init(list) {
    items = list;
    const canvas = $("game");
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    } catch (e) { failed = true; $("game-fallback").hidden = false; canvas.hidden = true; return; }
    renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    renderer.setClearColor(0x1b1d21);
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
    camera.position.set(0, 12, 11);
    camera.lookAt(0, 0, 0);
    scene.add(new THREE.HemisphereLight(0xf2f0eb, 0x2a2d33, 0.9));
    const sun = new THREE.DirectionalLight(0xffffff, 0.8);
    sun.position.set(4, 10, 6);
    scene.add(sun);

    const island = new THREE.Mesh(
      new THREE.CylinderGeometry(ISLAND, ISLAND + 0.5, 1.2, 6),
      new THREE.MeshStandardMaterial({ color: 0x3a3f47, flatShading: true })
    );
    island.position.y = -0.6;
    island.rotation.y = Math.PI / 6;
    scene.add(island);
    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(ISLAND - 0.2, 0.06, 6, 6),
      new THREE.MeshStandardMaterial({ color: 0x2b3fe0, flatShading: true })
    );
    rim.rotation.x = Math.PI / 2;
    rim.rotation.z = Math.PI / 6;
    rim.position.y = 0.02;
    scene.add(rim);

    ball = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.6, 1),
      new THREE.MeshStandardMaterial({ color: 0xf2f0eb, flatShading: true })
    );
    scene.add(ball);

    items.forEach((it, i) => {
      const a = (i / items.length) * Math.PI * 2 + 0.5;
      const r = 3 + (i % 2) * 1.6;
      const m = new THREE.Mesh(
        new THREE.BoxGeometry(0.8, 0.8, 0.8),
        new THREE.MeshStandardMaterial({ color: new THREE.Color(it.color), flatShading: true, emissive: new THREE.Color(it.color), emissiveIntensity: 0.25 })
      );
      m.position.set(Math.cos(a) * r, 0.9, Math.sin(a) * r);
      scene.add(m);
      cubes.push(m);
    });

    ro = new ResizeObserver(resize);
    ro.observe(canvas.parentElement);
    resize();

    addEventListener("keydown", (e) => {
      if (document.activeElement !== canvas) return;
      const k = e.key.toLowerCase();
      if (["arrowup", "arrowdown", "arrowleft", "arrowright", "w", "a", "s", "d"].includes(k)) { keys[k] = true; e.preventDefault(); }
    });
    addEventListener("keyup", (e) => { delete keys[e.key.toLowerCase()]; });
    canvas.addEventListener("pointerdown", (e) => { canvas.focus(); drag = { x: e.clientX, y: e.clientY, dx: 0, dy: 0 }; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      drag.dx = Math.max(-1, Math.min(1, (e.clientX - drag.x) / 50));
      drag.dy = Math.max(-1, Math.min(1, (e.clientY - drag.y) / 50));
    });
    const end = () => { drag = null; };
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);
    $("game-again").addEventListener("click", () => { reset(); start(); canvas.focus(); });
    reset();
    draw();
  }

  function resize() {
    if (!renderer) return;
    const p = $("game").parentElement;
    const w = p.clientWidth, h = p.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = w / h < 1 ? 55 : 38;
    camera.updateProjectionMatrix();
    draw();
  }

  function reset() {
    pos.x = 0; pos.z = 0; pos.y = 0.6; vel.x = 0; vel.z = 0;
    left = TIME; over = false; started = false; got.clear();
    cubes.forEach((c) => { c.visible = true; });
    hud();
    message("Click the game, then use arrow keys or WASD. Or drag.", false);
  }

  function step(dt) {
    let ax = 0, az = 0;
    if (keys.arrowleft || keys.a) ax -= 1;
    if (keys.arrowright || keys.d) ax += 1;
    if (keys.arrowup || keys.w) az -= 1;
    if (keys.arrowdown || keys.s) az += 1;
    if (drag) { ax += drag.dx; az += drag.dy; }
    vel.x += ax * 22 * dt; vel.z += az * 22 * dt;
    const damp = Math.pow(0.06, dt);
    vel.x *= damp; vel.z *= damp;
    if (ax || az) { started = true; message("", false); }
    pos.x += vel.x * dt; pos.z += vel.z * dt;
    if (Math.hypot(pos.x, pos.z) > ISLAND - 0.3) { pos.y -= 12 * dt; if (pos.y < -5) { pos.x = 0; pos.z = 0; pos.y = 0.6; vel.x = vel.z = 0; } }
    ball.rotation.x += vel.z * dt * 1.6;
    ball.rotation.z -= vel.x * dt * 1.6;
    cubes.forEach((c, i) => {
      if (!c.visible) return;
      c.rotation.y += dt * 1.2;
      c.position.y = 0.9 + Math.sin(last / 400 + i) * 0.12;
      if (Math.hypot(c.position.x - pos.x, c.position.z - pos.z) < 0.9 && pos.y > 0) { c.visible = false; got.add(i); hud(); }
    });
    if (!over && started) {
      left -= dt;
      if (got.size === items.length) { over = true; message(`All ${items.length} shipped with ${Math.ceil(left)} s left`, true); }
      else if (left <= 0) { over = true; left = 0; message(`Time's up: ${got.size} of ${items.length} shipped`, true); }
      hud();
    }
  }

  function draw() {
    if (!renderer) return;
    ball.position.set(pos.x, pos.y, pos.z);
    renderer.render(scene, camera);
  }

  function loop(t) {
    if (!running) return;
    const dt = Math.min(0.05, ((t - last) || 16) / 1000);
    last = t;
    step(dt);
    draw();
    raf = requestAnimationFrame(loop);
  }

  function start() {
    if (failed || running || !renderer) return;
    running = true; last = performance.now();
    raf = requestAnimationFrame(loop);
  }
  function stop() { running = false; cancelAnimationFrame(raf); }

  window.AgentGame = { init, start, stop, reset: () => { if (renderer) { reset(); draw(); } } };
})();
