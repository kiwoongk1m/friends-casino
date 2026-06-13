// Tiny Web Audio synth for the Crash "Rocket" game. No audio assets — every
// sound is generated. The AudioContext starts suspended; enable() must be
// called from a user gesture (the sound toggle button) before anything plays.

let ctx = null;
let master = null;
let engine = null; // continuous engine rumble while the rocket is climbing
let enabled = false;

function ac() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
  }
  return ctx;
}

export function isEnabled() {
  return enabled;
}

/** Resume the context (must run from a user gesture) and unmute. */
export async function enable() {
  const c = ac();
  if (!c) return false;
  if (c.state === 'suspended') {
    try {
      await c.resume();
    } catch {
      return false;
    }
  }
  enabled = true;
  master.gain.setTargetAtTime(0.9, c.currentTime, 0.05);
  return true;
}

export function disable() {
  enabled = false;
  stopEngine();
  if (master && ctx) master.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.05);
}

function noiseBuffer(c, seconds) {
  const len = Math.floor(c.sampleRate * seconds);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

/** Start the looping engine rumble (sawtooth + filtered noise). */
export function startEngine() {
  const c = ac();
  if (!enabled || !c || engine) return;
  const gain = c.createGain();
  gain.gain.value = 0;
  gain.connect(master);
  const filter = c.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 400;
  filter.connect(gain);
  const osc = c.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.value = 60;
  osc.connect(filter);
  const noise = c.createBufferSource();
  noise.buffer = noiseBuffer(c, 2);
  noise.loop = true;
  const nGain = c.createGain();
  nGain.gain.value = 0.35;
  noise.connect(nGain);
  nGain.connect(filter);
  osc.start();
  noise.start();
  engine = { osc, noise, gain, filter };
}

/** Track the climb: pitch, brightness and volume rise with the multiplier. */
export function updateEngine(multiplier) {
  const c = ac();
  if (!enabled || !engine || !c) return;
  const t = c.currentTime;
  const climb = Math.min(1, Math.log(Math.max(1, multiplier)) / Math.log(30));
  engine.osc.frequency.setTargetAtTime(58 + climb * 240, t, 0.12);
  engine.filter.frequency.setTargetAtTime(380 + climb * 3800, t, 0.12);
  engine.gain.gain.setTargetAtTime(0.1 + climb * 0.2, t, 0.12);
}

export function stopEngine() {
  const c = ac();
  if (!engine || !c) {
    engine = null;
    return;
  }
  const t = c.currentTime;
  try {
    engine.gain.gain.setTargetAtTime(0.0001, t, 0.05);
    engine.osc.stop(t + 0.2);
    engine.noise.stop(t + 0.2);
  } catch {
    /* already stopped */
  }
  engine = null;
}

/** Rising arpeggio when a new ×10 tier is reached; brighter each tier. */
export function tierBlip(tier) {
  const c = ac();
  if (!enabled || !c) return;
  const t = c.currentTime;
  const base = 440 + tier * 70;
  [0, 4, 7, 12].forEach((semi, i) => {
    const o = c.createOscillator();
    o.type = 'triangle';
    o.frequency.value = base * Math.pow(2, semi / 12);
    const g = c.createGain();
    const start = t + i * 0.05;
    g.gain.setValueAtTime(0.0001, start);
    g.gain.exponentialRampToValueAtTime(0.22, start + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, start + 0.32);
    o.connect(g);
    g.connect(master);
    o.start(start);
    o.stop(start + 0.34);
  });
}

/** Filtered noise burst sweeping down — the crash. */
export function explosion() {
  const c = ac();
  if (!enabled || !c) return;
  const t = c.currentTime;
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, 1);
  const f = c.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.setValueAtTime(2400, t);
  f.frequency.exponentialRampToValueAtTime(110, t + 0.6);
  const g = c.createGain();
  g.gain.setValueAtTime(0.6, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
  src.connect(f);
  f.connect(g);
  g.connect(master);
  src.start(t);
  src.stop(t + 0.75);
}

/** Pleasant ascending chord — a successful cash-out. */
export function cashChime() {
  const c = ac();
  if (!enabled || !c) return;
  const t = c.currentTime;
  [0, 4, 7, 11, 12].forEach((semi, i) => {
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.value = 523.25 * Math.pow(2, semi / 12);
    const g = c.createGain();
    const s = t + i * 0.06;
    g.gain.setValueAtTime(0.0001, s);
    g.gain.exponentialRampToValueAtTime(0.3, s + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, s + 0.5);
    o.connect(g);
    g.connect(master);
    o.start(s);
    o.stop(s + 0.55);
  });
}
