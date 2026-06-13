import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

// Canvas Plinko board with lightweight hand-rolled physics. The SERVER decides
// each ball's slot (fairness + wallet); we replay its 12-step path with gravity,
// peg bounces and a damped horizontal spring so the motion looks real while
// always landing in the authoritative slot. Many balls run at once.

const ROWS = 12;
const SLOTS = 13;
const CENTER = (SLOTS - 1) / 2; // 6
const MULTIPLIERS = [26, 10, 4, 1.7, 0.9, 0.7, 0.4, 0.7, 0.9, 1.7, 4, 10, 26];

const G = 2600; // gravity px/s²
const STIFF = 130; // horizontal spring toward the next gap
const DAMP = 14; // (underdamped → a little wobble between pegs)
const PEG_REST = 0.42; // vertical bounce off a peg
const FLOOR_REST = 0.4; // bounce on the bin floor

function slotColor(i) {
  const dist = Math.abs(i - CENTER) / CENTER; // 0 center → 1 edge
  return `hsl(${140 - dist * 140}, 70%, 56%)`;
}

const PlinkoBoard = forwardRef(function PlinkoBoard({ onLand }, ref) {
  const canvasRef = useRef(null);
  const ballsRef = useRef([]);
  const pingsRef = useRef([]); // transient peg flashes {x,y,life}
  const flashRef = useRef(new Array(SLOTS).fill(0)); // bin flash timestamps
  const geomRef = useRef(null);
  const onLandRef = useRef(onLand);
  onLandRef.current = onLand;

  useImperativeHandle(ref, () => ({
    drop(result) {
      const g = geomRef.current;
      if (!g) return;
      // Per-row horizontal offset (in units from center) along the server path.
      const off = [];
      let cum = 0;
      for (let r = 0; r < ROWS; r++) {
        cum += result.path[r] ? 0.5 : -0.5;
        off.push(cum);
      }
      ballsRef.current.push({
        x: g.centerX + (Math.random() - 0.5) * 4,
        y: g.padTop - g.unit * 0.7,
        vx: 0,
        vy: 0,
        row: 0,
        off, // off[r] = unit offset after hitting row r
        slot: result.slot,
        result,
        settled: false,
        restT: 0,
        landed: false,
        hue: 38 + Math.random() * 14,
      });
      if (ballsRef.current.length > 40) ballsRef.current.shift();
    },
  }));

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let raf = 0;

    function layout() {
      const W = canvas.clientWidth || 460;
      const unit = W / (SLOTS + 1);
      const padTop = unit * 1.1;
      const rowH = unit * 0.92;
      const binH = unit * 1.5;
      const H = padTop + ROWS * rowH + binH + 4;
      canvas.style.height = `${H}px`;
      canvas.width = Math.floor(W * dpr);
      canvas.height = Math.floor(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const centerX = W / 2;
      const pegs = [];
      for (let r = 0; r < ROWS; r++) {
        for (let j = 0; j <= r; j++) {
          pegs.push({ x: centerX + (j - r / 2) * unit, y: padTop + r * rowH });
        }
      }
      const binTop = padTop + ROWS * rowH;
      geomRef.current = {
        W, H, unit, padTop, rowH, binH, centerX, pegs, binTop,
        ballR: unit * 0.19,
        pegR: Math.max(2, unit * 0.09),
        pegYOf: (r) => padTop + r * rowH,
        binCenterX: (i) => centerX + (i - CENTER) * unit,
        binFloor: binTop + binH - unit * 0.3,
      };
    }
    layout();
    const ro = new ResizeObserver(layout);
    ro.observe(canvas);

    let last = performance.now();
    function frame(now) {
      const dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      stepAll(dt, now);
      drawAll(now);
      raf = requestAnimationFrame(frame);
    }

    function stepAll(dt, now) {
      const g = geomRef.current;
      const balls = ballsRef.current;
      for (let bi = balls.length - 1; bi >= 0; bi--) {
        const b = balls[bi];
        if (b.settled) {
          b.restT += dt;
          if (b.restT > 1.1) balls.splice(bi, 1); // fade out then remove
          continue;
        }
        b.vy += G * dt;

        // Horizontal: spring toward the gap we're heading into.
        const targetOff = b.row === 0 ? 0 : b.off[b.row - 1];
        let targetX =
          b.row >= ROWS ? g.binCenterX(b.slot) : g.centerX + targetOff * g.unit;
        const ax = (targetX - b.x) * STIFF - b.vx * DAMP;
        b.vx += ax * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;

        // Peg-row hit?
        if (b.row < ROWS && b.y >= g.pegYOf(b.row)) {
          b.y = g.pegYOf(b.row);
          b.vy = -Math.abs(b.vy) * PEG_REST; // little hop
          b.vx += (Math.random() - 0.5) * g.unit * 1.4; // natural scatter
          // light the nearest peg in this row
          const px = g.centerX + (b.off[b.row] ?? 0) * g.unit;
          pingsRef.current.push({ x: px, y: g.pegYOf(b.row), life: 0.35 });
          b.row += 1;
        }

        // In the bin region: keep it inside the target slot, settle on the floor.
        if (b.row >= ROWS) {
          const c = g.binCenterX(b.slot);
          const half = g.unit * 0.36;
          if (b.x < c - half) b.x = c - half;
          if (b.x > c + half) b.x = c + half;
          if (b.y >= g.binFloor) {
            b.y = g.binFloor;
            if (!b.landed) {
              b.landed = true;
              flashRef.current[b.slot] = now;
              onLandRef.current?.(b.result);
            }
            if (Math.abs(b.vy) < 40) {
              b.vy = 0;
              b.settled = true;
              b.x = c;
            } else {
              b.vy = -Math.abs(b.vy) * FLOOR_REST;
            }
          }
        }
      }
      // peg pings fade
      const pings = pingsRef.current;
      for (let i = pings.length - 1; i >= 0; i--) {
        pings[i].life -= dt;
        if (pings[i].life <= 0) pings.splice(i, 1);
      }
    }

    function drawAll(now) {
      const g = geomRef.current;
      ctx.clearRect(0, 0, g.W, g.H);

      // bins
      for (let i = 0; i < SLOTS; i++) {
        const cx = g.binCenterX(i);
        const w = g.unit * 0.9;
        const flash = flashRef.current[i];
        const t = flash ? Math.max(0, 1 - (now - flash) / 450) : 0;
        const col = slotColor(i);
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.16 + t * 0.7;
        roundRect(ctx, cx - w / 2, g.binTop + 2, w, g.binH - 4, 6);
        ctx.fill();
        ctx.globalAlpha = 1;
        if (t > 0) {
          ctx.shadowColor = col;
          ctx.shadowBlur = 18 * t;
          roundRect(ctx, cx - w / 2, g.binTop + 2, w, g.binH - 4, 6);
          ctx.fill();
          ctx.shadowBlur = 0;
        }
        ctx.fillStyle = '#fff';
        ctx.globalAlpha = 0.85;
        ctx.font = `600 ${Math.max(9, g.unit * 0.34)}px Segoe UI, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const label = MULTIPLIERS[i] < 1 ? `${MULTIPLIERS[i]}x` : `${MULTIPLIERS[i]}x`;
        ctx.fillText(label, cx, g.binTop + g.binH / 2 - g.unit * (1 - t) * 0.06);
        ctx.globalAlpha = 1;
      }

      // peg pings (under pegs)
      ctx.globalCompositeOperation = 'lighter';
      for (const p of pingsRef.current) {
        ctx.fillStyle = `rgba(233,200,115,${p.life})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, g.pegR * 3 * p.life, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';

      // pegs
      ctx.fillStyle = 'rgba(220,228,245,0.85)';
      for (const peg of g.pegs) {
        ctx.beginPath();
        ctx.arc(peg.x, peg.y, g.pegR, 0, Math.PI * 2);
        ctx.fill();
      }

      // balls
      for (const b of ballsRef.current) {
        const a = b.settled ? Math.max(0, 1 - b.restT / 1.1) : 1;
        const grad = ctx.createRadialGradient(
          b.x - g.ballR * 0.3, b.y - g.ballR * 0.3, g.ballR * 0.2,
          b.x, b.y, g.ballR,
        );
        grad.addColorStop(0, `hsla(${b.hue + 18}, 100%, 75%, ${a})`);
        grad.addColorStop(1, `hsla(${b.hue}, 90%, 52%, ${a})`);
        ctx.fillStyle = grad;
        ctx.shadowColor = `hsla(${b.hue}, 90%, 60%, ${a})`;
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.arc(b.x, b.y, g.ballR, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    }

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  return <canvas ref={canvasRef} className="plinko-canvas" aria-hidden="true" />;
});

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export default PlinkoBoard;
