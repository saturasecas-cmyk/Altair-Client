// Animated background: parallax stars, drifting glow particles, shooting stars and click bursts.
// One small 2D canvas, capped at ~30 fps, paused whenever the window is hidden or unfocused.
(() => {
  const canvas = document.getElementById('fx');
  const g = canvas.getContext('2d');
  const LEVELS = { off: null, low: { s: 40, m: 10 }, normal: { s: 80, m: 26 }, high: { s: 150, m: 50 } };
  let W = 0, H = 0, level = 'normal', stars = [], motes = [], bursts = [], shoot = null, nextShoot = 4;
  let running = false, raf = 0, last = 0, mx = 0, my = 0, tx = 0, ty = 0;

  // pre-rendered glow sprites (drawImage is far cheaper than gradients every frame)
  function sprite(color) {
    const c = document.createElement('canvas');
    c.width = c.height = 48;
    const x = c.getContext('2d');
    const gr = x.createRadialGradient(24, 24, 0, 24, 24, 24);
    gr.addColorStop(0, color + 'ff');
    gr.addColorStop(0.35, color + '55');
    gr.addColorStop(1, color + '00');
    x.fillStyle = gr;
    x.fillRect(0, 0, 48, 48);
    return c;
  }
  const SPR = [sprite('#8b7cff'), sprite('#5aa2ff'), sprite('#ffffff'), sprite('#c07bff')];

  function resize() {
    W = canvas.width = Math.max(1, innerWidth);
    H = canvas.height = Math.max(1, innerHeight);
  }

  function build() {
    const cfg = LEVELS[level];
    stars = [];
    motes = [];
    if (!cfg) return;
    for (let i = 0; i < cfg.s; i++) {
      const z = Math.random();
      stars.push({ x: Math.random() * W, y: Math.random() * H, z, r: 0.6 + z * 1.3, ph: Math.random() * 6.28, sp: 0.4 + Math.random() * 1.4, v: 2 + z * 7 });
    }
    for (let i = 0; i < cfg.m; i++) motes.push(newMote(true));
  }
  function newMote(anywhere) {
    return { x: Math.random() * W, y: anywhere ? Math.random() * H : H + 20, s: 6 + Math.random() * 14, v: 8 + Math.random() * 22, sw: Math.random() * 6.28, sa: 8 + Math.random() * 20, a: 0.12 + Math.random() * 0.3, k: (Math.random() * SPR.length) | 0 };
  }

  function frame(t) {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    if (t - last < 33) return; // ~30 fps
    const dt = Math.min(0.1, (t - last) / 1000);
    last = t;
    mx += (tx - mx) * 0.05;
    my += (ty - my) * 0.05;
    g.clearRect(0, 0, W, H);
    const time = t / 1000;

    g.fillStyle = '#fff';
    for (const s of stars) {
      s.y -= s.v * dt * 0.4;
      if (s.y < -2) { s.y = H + 2; s.x = Math.random() * W; }
      const a = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(time * s.sp + s.ph));
      g.globalAlpha = a * (0.4 + s.z * 0.6);
      const px = s.x + mx * s.z * 14, py = s.y + my * s.z * 14;
      g.fillRect(px, py, s.r, s.r);
    }
    for (const m of motes) {
      m.y -= m.v * dt;
      const x = m.x + Math.sin(time * 0.6 + m.sw) * m.sa + mx * 10;
      if (m.y < -30) Object.assign(m, newMote(false));
      g.globalAlpha = m.a * Math.min(1, (H - m.y) / 120) * Math.min(1, (m.y + 30) / 120);
      const d = m.s * 2.4;
      g.drawImage(SPR[m.k], x - d / 2, m.y - d / 2, d, d);
    }
    // shooting star
    nextShoot -= dt;
    if (!shoot && nextShoot <= 0 && LEVELS[level]) {
      shoot = { x: Math.random() * W * 0.8, y: Math.random() * H * 0.35, vx: 520 + Math.random() * 240, vy: 210 + Math.random() * 120, life: 0 };
      nextShoot = 6 + Math.random() * 9;
    }
    if (shoot) {
      shoot.life += dt;
      shoot.x += shoot.vx * dt;
      shoot.y += shoot.vy * dt;
      const a = Math.max(0, 1 - shoot.life / 0.9);
      g.globalAlpha = a;
      const grd = g.createLinearGradient(shoot.x, shoot.y, shoot.x - shoot.vx * 0.12, shoot.y - shoot.vy * 0.12);
      grd.addColorStop(0, '#ffffff');
      grd.addColorStop(1, 'rgba(139,124,255,0)');
      g.strokeStyle = grd;
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(shoot.x, shoot.y);
      g.lineTo(shoot.x - shoot.vx * 0.12, shoot.y - shoot.vy * 0.12);
      g.stroke();
      if (a <= 0 || shoot.x > W + 50 || shoot.y > H + 50) shoot = null;
    }
    // bursts
    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      b.life += dt;
      if (b.life >= b.max) { bursts.splice(i, 1); continue; }
      b.vy += 260 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      g.globalAlpha = Math.max(0, 1 - b.life / b.max);
      const d = b.s * 2;
      g.drawImage(SPR[b.k], b.x - d / 2, b.y - d / 2, d, d);
    }
    g.globalAlpha = 1;
    if (!bursts.length && !LEVELS[level]) stop();
  }

  function start() {
    if (running || !LEVELS[level] && !bursts.length) return;
    if (document.hidden || !document.hasFocus()) return;
    running = true;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    running = false;
    cancelAnimationFrame(raf);
  }

  window.altairFx = {
    setLevel(l) {
      level = LEVELS.hasOwnProperty(l) ? l : 'normal';
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) level = 'off';
      build();
      g.clearRect(0, 0, W, H);
      if (LEVELS[level]) start(); else stop();
    },
    /** A small explosion of particles at (x, y). */
    burst(x, y, n) {
      if (!LEVELS[level]) return;
      for (let i = 0; i < n; i++) {
        const a = Math.random() * 6.28, sp = 60 + Math.random() * 240;
        bursts.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 90, s: 5 + Math.random() * 10, k: (Math.random() * SPR.length) | 0, life: 0, max: 0.7 + Math.random() * 0.7 });
      }
      start();
    }
  };

  addEventListener('resize', () => { resize(); build(); });
  addEventListener('mousemove', (e) => { tx = e.clientX / W - 0.5; ty = e.clientY / H - 0.5; }, { passive: true });
  addEventListener('blur', stop);
  addEventListener('focus', start);
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  resize();
})();
