#!/usr/bin/env node
// Monte Carlo harness for the Slots 2.0 engine.
//
//   node scripts/slots2-rtp.mjs [--spins N] [--seed S] [--stake T]
//
// Runs N spins (default 10M, seeded -> reproducible) against the medium
// config and reports RTP, the component decomposition vs the design budget,
// hit frequency, feature trigger rates, win percentiles, volatility index,
// and max win. Exits non-zero with FAIL lines if any acceptance gate misses:
//   RTP 96.0 +/-0.3 - hit frequency 22-28% - each component +/-1.5pp of budget.

import { createRng, selfTest } from '../server/src/slots2/rng.js';
import { playSpin } from '../server/src/slots2/engine.js';
import config from '../server/src/slots2/config.medium.js';

selfTest();

// --- CLI -------------------------------------------------------------------
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const SPINS = Number(opt('spins', 10_000_000));
const SEED = opt('seed', 'midnight-vault-gate');
const STAKE = Number(opt('stake', 20)); // divisible by 20 -> no line-win floor dust
if (!Number.isInteger(SPINS) || SPINS <= 0) throw new Error('--spins must be a positive integer');
if (!Number.isInteger(STAKE) || STAKE <= 0) throw new Error('--stake must be a positive integer');

// Design budget (% of total staked) and gates.
const BUDGET = { lines: 61, freeSpins: 15, pick: 7, holdWin: 9, scatter: 4 };
const RTP_TARGET = 96.0;
const RTP_TOL = 0.3;
const HIT_MIN = 22;
const HIT_MAX = 28;
const COMPONENT_TOL = 1.5;
const TRIGGER_TARGETS = { freeSpins: 180, pick: 280, holdWin: 220 };

// --- Run -------------------------------------------------------------------
const rng = createRng(SEED);
const sums = { lines: 0, scatter: 0, freeSpins: 0, pick: 0, holdWin: 0 };
const triggers = { freeSpins: 0, pick: 0, holdWin: 0 };
let hits = 0;
let sumReturn = 0;
let sumReturnSq = 0;
let maxWin = 0;
const winHist = new Map(); // payout tokens -> count (winning spins only)

const t0 = performance.now();
for (let i = 0; i < SPINS; i++) {
  const r = playSpin(config, rng, STAKE);
  sums.lines += r.linesTotal;
  sums.scatter += r.scatterPay;
  if (r.freeSpins) {
    sums.freeSpins += r.freeSpins.total;
    triggers.freeSpins++;
  }
  if (r.pick) {
    sums.pick += r.pick.total;
    triggers.pick++;
  }
  if (r.holdWin) {
    sums.holdWin += r.holdWin.total;
    triggers.holdWin++;
  }
  const p = r.totalPayout;
  if (p > 0) {
    hits++;
    winHist.set(p, (winHist.get(p) ?? 0) + 1);
    if (p > maxWin) maxWin = p;
  }
  const ret = p / STAKE;
  sumReturn += ret;
  sumReturnSq += ret * ret;
}
const elapsed = (performance.now() - t0) / 1000;

// --- Stats -----------------------------------------------------------------
const staked = SPINS * STAKE;
const pct = (tokens) => (100 * tokens) / staked;
const rtp = pct(Object.values(sums).reduce((a, b) => a + b, 0));
const hitPct = (100 * hits) / SPINS;
const mean = sumReturn / SPINS;
const variance = sumReturnSq / SPINS - mean * mean;
const volatility = Math.sqrt(Math.max(variance, 0));

function percentile(q) {
  // q-th percentile of winning-spin payouts, in x stake.
  const keys = [...winHist.keys()].sort((a, b) => a - b);
  const target = q * hits;
  let seen = 0;
  for (const k of keys) {
    seen += winHist.get(k);
    if (seen >= target) return k / STAKE;
  }
  return keys.length ? keys[keys.length - 1] / STAKE : 0;
}

const rate = (n) => (n > 0 ? `1/${Math.round(SPINS / n)}` : 'never');
const f = (x, d = 2) => x.toFixed(d);

console.log(`Slots 2.0 Monte Carlo — config ${config.configVersion}`);
console.log(
  `spins=${SPINS.toLocaleString('en-US')} seed=${JSON.stringify(SEED)} stake=${STAKE} ` +
    `(${f(elapsed, 1)}s, ${Math.round(SPINS / elapsed).toLocaleString('en-US')} spins/s)`,
);
console.log('');
console.log(`Overall RTP        ${f(rtp)}%   (target ${f(RTP_TARGET, 1)} +/- ${RTP_TOL})`);
console.log(`Hit frequency      ${f(hitPct)}%   (gate ${HIT_MIN}-${HIT_MAX}%)`);
console.log(`Volatility index   ${f(volatility)}  (stddev of per-spin return)`);
console.log(`Max win observed   ${f(maxWin / STAKE, 1)}x stake`);
console.log('');
console.log('RTP decomposition        actual   budget');
const LABELS = {
  lines: 'Base game line wins',
  freeSpins: 'Free spins',
  pick: 'Pick-a-Prize',
  holdWin: 'Hold & Win',
  scatter: 'Scatter pays',
};
for (const key of Object.keys(BUDGET)) {
  console.log(`  ${LABELS[key].padEnd(22)} ${f(pct(sums[key])).padStart(6)}%  ${String(BUDGET[key]).padStart(5)}%`);
}
console.log('');
console.log('Feature triggers          rate     target    avg award');
for (const key of Object.keys(TRIGGER_TARGETS)) {
  const avg = triggers[key] ? sums[key] / triggers[key] / STAKE : 0;
  console.log(
    `  ${LABELS[key].padEnd(22)} ${rate(triggers[key]).padStart(7)}   1/${TRIGGER_TARGETS[key]}    ${f(avg, 1)}x`,
  );
}
console.log('');
console.log(
  `Win percentiles (x stake, winning spins): p50=${f(percentile(0.5), 2)} ` +
    `p90=${f(percentile(0.9), 2)} p99=${f(percentile(0.99), 2)} p99.9=${f(percentile(0.999), 2)}`,
);

// --- Gates -----------------------------------------------------------------
const failures = [];
if (Math.abs(rtp - RTP_TARGET) > RTP_TOL) {
  failures.push(`RTP ${f(rtp)}% outside ${f(RTP_TARGET, 1)} +/- ${RTP_TOL}`);
}
if (hitPct < HIT_MIN || hitPct > HIT_MAX) {
  failures.push(`hit frequency ${f(hitPct)}% outside ${HIT_MIN}-${HIT_MAX}%`);
}
for (const [key, budget] of Object.entries(BUDGET)) {
  const actual = pct(sums[key]);
  if (Math.abs(actual - budget) > COMPONENT_TOL) {
    failures.push(`${LABELS[key]} ${f(actual)}% outside ${budget} +/- ${COMPONENT_TOL}pp`);
  }
}

console.log('');
if (failures.length) {
  for (const msg of failures) console.error(`FAIL: ${msg}`);
  process.exit(1);
}
console.log('PASS: all gates met (RTP, hit frequency, component split)');
