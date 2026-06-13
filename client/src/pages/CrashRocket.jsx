import { useEffect, useRef } from 'react';
import * as sound from '../sound.js';

// Self-scaling rocket animation for the Crash game. The multiplier streams in
// from the server; this only renders it. Every +10x (a new "tier") layers on
// more spectacle: hotter exhaust, shock rings, denser starfield, nebula glow,
// and screen shake. All drawing is canvas + emoji — no image assets.

const PAD = { l: 38, r: 18, t: 28, b: 42 };
const TIER_HUES = [45, 190, 305, 130, 0]; // gold, cyan, magenta, green, red…

function tierHue(tier, now) {
  if (tier <= 0) return 45;
  if (tier >= 5) return (now / 12) % 360; // rainbow at the very top
  return TIER_HUES[Math.min(tier, TIER_HUES.length - 1)];
}

function emit(M, n, hue) {
  const { x, y } = M.tip;
  for (let i = 0; i < n; i++) {
    const ang = M.travel + Math.PI + (Math.random() - 0.5) * 0.8;
    const sp = 40 + Math.random() * 120;
    M.particles.push({
      x,
      y,
      vx: Math.cos(ang) * sp,
      vy: Math.sin(ang) * sp + 20,
      life: 0.5 + Math.random() * 0.5,
      max: 1,
      size: 2 + Math.random() * 3,
      hue: hue + (Math.random() - 0.5) * 30,
    });
  }
  if (M.particles.length > 320) M.particles.splice(0, M.particles.length - 320);
}

function step(M, s, dt, now) {
  // ---- phase transitions ----
  if (s.phase !== M.lastPhase) {
    if (s.phase === 'running') {
      M.runStart = now;
      M.lastTier = 0;
      M.particles.length = 0;
      if (s.soundOn) sound.startEngine();
    } else if (s.phase === 'crashed' && M.lastPhase === 'running') {
      M.crashAt = now;
      M.shake = 1;
      const { x, y } = M.tip;
      for (let i = 0; i < 70; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 60 + Math.random() * 320;
        M.debris.push({
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          life: 0.7 + Math.random() * 0.8,
          max: 1.5,
          size: 2 + Math.random() * 4,
          hue: 20 + Math.random() * 30,
        });
      }
      sound.explosion();
      sound.stopEngine();
    } else if (s.phase === 'betting') {
      M.lastTier = 0;
      sound.stopEngine();
    }
    M.lastPhase = s.phase;
  }

  // ---- engine sound tracks the climb ----
  if (s.phase === 'running' && s.soundOn) {
    sound.startEngine();
    sound.updateEngine(s.multiplier);
  } else if (!s.soundOn) {
    sound.stopEngine();
  }

  // ---- tier ups ----
  if (s.phase === 'running') {
    const tier = Math.floor(s.multiplier / 10);
    if (tier > M.lastTier) {
      M.lastTier = tier;
      M.shake = Math.min(1, 0.5 + tier * 0.12);
      M.shocks.push({ x: M.tip.x, y: M.tip.y, r: 8, max: 220, life: 1 });
      if (s.soundOn) sound.tierBlip(tier);
    }
    // exhaust
    const tier0 = Math.max(0, M.lastTier);
    emit(M, 2 + Math.min(tier0, 5), tierHue(tier0, now));
    if (tier0 >= 3 && Math.random() < 0.4) {
      M.sparkles.push({
        x: M.tip.x + (Math.random() - 0.5) * 60,
        y: M.tip.y + (Math.random() - 0.5) * 40,
        life: 0.6,
        max: 0.6,
        size: 1 + Math.random() * 2,
      });
    }
  }

  // ---- integrate particles ----
  const age = (arr) => {
    for (let i = arr.length - 1; i >= 0; i--) {
      const p = arr[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 60 * dt; // gravity-ish
      p.life -= dt;
      if (p.life <= 0) arr.splice(i, 1);
    }
  };
  age(M.particles);
  age(M.debris);
  for (let i = M.sparkles.length - 1; i >= 0; i--) {
    M.sparkles[i].life -= dt;
    if (M.sparkles[i].life <= 0) M.sparkles.splice(i, 1);
  }
  for (let i = M.shocks.length - 1; i >= 0; i--) {
    const sh = M.shocks[i];
    sh.r += 260 * dt;
    sh.life -= dt * 0.9;
    if (sh.life <= 0 || sh.r > sh.max) M.shocks.splice(i, 1);
  }
  M.shake = Math.max(0, M.shake - dt * 2.2);

  // ---- starfield scroll (faster as it climbs) ----
  const climb =
    s.phase === 'running'
      ? Math.min(1, Math.log(Math.max(1, s.multiplier)) / Math.log(30))
      : 0.04;
  M.starV = 0.04 + climb * 0.9;
}

function geom(M, s, W, H, now) {
  const plotW = W - PAD.l - PAD.r;
  const plotH = H - PAD.t - PAD.b;
  const m = Math.max(1, s.multiplier);
  const elapsed = s.phase === 'running' ? Math.max(0.05, (now - M.runStart) / 1000) : 1;
  const rate = m > 1.001 ? Math.log(m) / elapsed : 0.15;
  const viewMax = Math.max(2.2, m * 1.25);
  const xMax = Math.max(5, elapsed * 1.3);
  const xOf = (tt) => PAD.l + (tt / xMax) * plotW;
  const yOf = (mm) => PAD.t + plotH - ((mm - 1) / (viewMax - 1)) * plotH;
  return { plotW, plotH, m, elapsed, rate, viewMax, xMax, xOf, yOf };
}

function draw(ctx, M, s, W, H, now) {
  ctx.clearRect(0, 0, W, H);
  const tier = M.lastPhase === 'running' || s.phase === 'crashed' ? M.lastTier : 0;

  // background
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#070b16');
  bg.addColorStop(1, '#04060d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  // Screen shake can trigger vestibular discomfort — skip it under reduced motion.
  if (M.shake > 0.001 && !M.reduceMotion) {
    ctx.translate((Math.random() - 0.5) * M.shake * 14, (Math.random() - 0.5) * M.shake * 14);
  }

  // nebula glow grows with tier
  if (tier >= 1) {
    const hue = tierHue(tier, now);
    const neb = ctx.createRadialGradient(W * 0.5, H * 0.45, 20, W * 0.5, H * 0.45, W * 0.7);
    neb.addColorStop(0, `hsla(${hue}, 80%, 55%, ${Math.min(0.22, 0.06 * tier)})`);
    neb.addColorStop(1, 'transparent');
    ctx.fillStyle = neb;
    ctx.fillRect(0, 0, W, H);
  }

  // starfield (parallax + twinkle)
  for (const st of M.stars) {
    st.y += M.starV * st.z * 0.016;
    if (st.y > 1) st.y -= 1;
    const tw = 0.5 + 0.5 * Math.sin(now * 0.004 + st.tw);
    const a = (0.25 + st.z * 0.6) * tw * (tier >= 2 ? 1.25 : 1);
    ctx.fillStyle = `rgba(255,255,255,${a})`;
    const sz = st.z * (tier >= 2 ? 2.1 : 1.7);
    ctx.fillRect(st.x * W, st.y * H, sz, sz);
  }

  const g = geom(M, s, W, H, now);

  // multiplier gridlines (convey the self-scaling axis)
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.lineWidth = 1;
  ctx.font = '11px Segoe UI, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const ticks = 4;
  for (let i = 1; i <= ticks; i++) {
    const mm = 1 + ((g.viewMax - 1) * i) / ticks;
    const y = g.yOf(mm);
    ctx.beginPath();
    ctx.moveTo(PAD.l, y);
    ctx.lineTo(W - PAD.r, y);
    ctx.stroke();
    ctx.fillText(`${mm.toFixed(mm < 10 ? 1 : 0)}x`, 4, y);
  }

  // the trajectory curve (running or frozen on crash)
  if (s.phase === 'running' || s.phase === 'crashed') {
    const N = 36;
    const pts = [];
    for (let i = 0; i <= N; i++) {
      const u = i / N;
      const tt = u * g.elapsed;
      const mm = Math.min(g.viewMax, Math.exp(g.rate * tt));
      pts.push([g.xOf(tt), g.yOf(mm)]);
    }
    const tip = pts[pts.length - 1];
    const prev = pts[pts.length - 2] || tip;
    M.tip.x = tip[0];
    M.tip.y = tip[1];
    M.travel = Math.atan2(tip[1] - prev[1], tip[0] - prev[0]);

    const hue = tierHue(tier, now);
    const crashed = s.phase === 'crashed';
    // fill under the curve
    ctx.beginPath();
    ctx.moveTo(pts[0][0], g.yOf(1));
    for (const p of pts) ctx.lineTo(p[0], p[1]);
    ctx.lineTo(tip[0], g.yOf(1));
    ctx.closePath();
    const fill = ctx.createLinearGradient(0, PAD.t, 0, H - PAD.b);
    fill.addColorStop(0, `hsla(${hue}, 85%, 60%, ${crashed ? 0.08 : 0.26})`);
    fill.addColorStop(1, 'hsla(0, 0%, 100%, 0)');
    ctx.fillStyle = fill;
    ctx.fill();
    // stroke
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts) ctx.lineTo(p[0], p[1]);
    ctx.lineWidth = 3 + Math.min(tier, 4);
    ctx.strokeStyle = crashed ? 'rgba(240,96,122,0.5)' : `hsl(${hue}, 90%, 65%)`;
    ctx.shadowColor = ctx.strokeStyle;
    ctx.shadowBlur = crashed ? 4 : 14 + tier * 6;
    ctx.stroke();
    ctx.shadowBlur = 0;
  } else {
    // idle on the pad
    M.tip.x = W / 2;
    M.tip.y = H - PAD.b - 8;
    M.travel = -Math.PI / 2;
  }

  // shock rings
  ctx.globalCompositeOperation = 'lighter';
  for (const sh of M.shocks) {
    ctx.beginPath();
    ctx.arc(sh.x, sh.y, sh.r, 0, Math.PI * 2);
    ctx.strokeStyle = `hsla(${tierHue(tier, now)}, 90%, 70%, ${sh.life * 0.5})`;
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  // exhaust + debris particles
  for (const p of M.particles) {
    const a = p.life / p.max;
    ctx.fillStyle = `hsla(${p.hue}, 95%, 65%, ${a})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * a, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const p of M.debris) {
    const a = Math.max(0, p.life / p.max);
    ctx.fillStyle = `hsla(${p.hue}, 95%, 60%, ${a})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * a, 0, Math.PI * 2);
    ctx.fill();
  }
  for (const sp of M.sparkles) {
    const a = sp.life / sp.max;
    ctx.fillStyle = `rgba(255,255,255,${a})`;
    ctx.fillRect(sp.x, sp.y, sp.size, sp.size);
  }
  ctx.globalCompositeOperation = 'source-over';

  // rocket / explosion
  if (s.phase === 'crashed') {
    const t = (now - M.crashAt) / 1000;
    if (t < 0.4) {
      ctx.globalCompositeOperation = 'lighter';
      const r = 20 + t * 260;
      const flash = ctx.createRadialGradient(M.tip.x, M.tip.y, 0, M.tip.x, M.tip.y, r);
      flash.addColorStop(0, `rgba(255,220,150,${Math.max(0, 0.8 - t * 2)})`);
      flash.addColorStop(1, 'transparent');
      ctx.fillStyle = flash;
      ctx.beginPath();
      ctx.arc(M.tip.x, M.tip.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
  } else {
    const glow = s.phase === 'running' ? 18 + tier * 8 : 10;
    ctx.save();
    ctx.translate(M.tip.x, M.tip.y);
    ctx.rotate(M.travel + Math.PI / 4);
    ctx.shadowColor = `hsl(${tierHue(tier, now)}, 90%, 60%)`;
    ctx.shadowBlur = glow;
    ctx.font = `${30 + Math.min(tier, 4) * 3}px serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('🚀', 0, 0);
    ctx.restore();
    ctx.shadowBlur = 0;
  }

  ctx.restore();
}

export default function CrashRocket({ phase, multiplier, crashPoint, soundOn }) {
  const canvasRef = useRef(null);
  const propsRef = useRef({});
  propsRef.current = { phase, multiplier, crashPoint, soundOn };

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let W = 0;
    let H = 0;
    const resize = () => {
      const r = canvas.getBoundingClientRect();
      W = r.width || 480;
      H = r.height || 280;
      canvas.width = Math.floor(W * dpr);
      canvas.height = Math.floor(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const M = {
      stars: [],
      particles: [],
      debris: [],
      sparkles: [],
      shocks: [],
      tip: { x: W / 2, y: H / 2 },
      travel: -Math.PI / 2,
      lastPhase: null,
      runStart: 0,
      lastTier: 0,
      shake: 0,
      crashAt: 0,
      starV: 0.05,
      reduceMotion:
        window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    };
    for (let i = 0; i < 170; i++) {
      M.stars.push({ x: Math.random(), y: Math.random(), z: 0.2 + Math.random() * 0.8, tw: Math.random() * 6.28 });
    }

    let raf = 0;
    let last = performance.now();
    const loop = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      step(M, propsRef.current, dt, now);
      draw(ctx, M, propsRef.current, W, H, now);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      sound.stopEngine();
    };
  }, []);

  return <canvas ref={canvasRef} className="crash-canvas" aria-hidden="true" />;
}
