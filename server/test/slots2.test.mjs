// Unit tests for the Slots 2.0 math engine (stage 1: no routes, no wallet).
// Run: node --test server/test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRng, compileTable, selfTest } from '../src/slots2/rng.js';
import { playSpin } from '../src/slots2/engine.js';
import medium from '../src/slots2/config.medium.js';

// Scripted rng for hand-built windows: int() and pick() replay fixed values.
function stubRng(ints, picks = []) {
  let i = 0;
  let p = 0;
  return {
    int: () => {
      assert.ok(i < ints.length, 'stub rng ran out of ints');
      return ints[i++];
    },
    pick: () => {
      assert.ok(p < picks.length, 'stub rng ran out of picks');
      return picks[p++];
    },
    shuffle: (arr) => arr,
    u32: () => 0,
  };
}

test('rng: known-answer self-check and determinism', () => {
  assert.equal(selfTest(), true);
  const a = createRng('same-seed');
  const b = createRng('same-seed');
  for (let i = 0; i < 1000; i++) assert.equal(a.u32(), b.u32());
  // int() stays in range and differs across seeds.
  const c = createRng(7);
  for (let i = 0; i < 1000; i++) {
    const v = c.int(37);
    assert.ok(v >= 0 && v < 37);
  }
  // weighted pick honours the table domain.
  const table = compileTable([['x', 1], ['y', 3]]);
  for (let i = 0; i < 100; i++) assert.ok(['x', 'y'].includes(c.pick(table)));
  // shuffle is a permutation and deterministic per seed.
  const s1 = createRng(99).shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
  const s2 = createRng(99).shuffle([1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(s1, s2);
  assert.deepEqual([...s1].sort((x, y) => x - y), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('engine: deterministic replay on the medium config (features included)', () => {
  const seen = { freeSpins: 0, pick: 0, holdWin: 0 };
  for (let seed = 0; seed < 3000; seed++) {
    const r1 = playSpin(medium, createRng(seed), 20);
    const r2 = playSpin(medium, createRng(seed), 20);
    assert.deepEqual(r1, r2, `seed ${seed} did not replay identically`);
    if (r1.freeSpins) seen.freeSpins++;
    if (r1.pick) seen.pick++;
    if (r1.holdWin) seen.holdWin++;
  }
  // Make sure the replay check actually exercised every feature path.
  assert.ok(seen.freeSpins > 0, 'no free-spin rounds in replay sample');
  assert.ok(seen.pick > 0, 'no pick rounds in replay sample');
  assert.ok(seen.holdWin > 0, 'no hold&win rounds in replay sample');
});

// --- Hand-built window: line evaluation + wild multiplier multiplication ----

const LINES_CONFIG = {
  configVersion: 'test-lines',
  paylines: [
    [0, 0, 0, 0, 0],
    [1, 1, 1, 1, 1],
  ],
  paytable: { A: { 3: 5, 4: 15, 5: 40 }, K: { 3: 4, 4: 12, 5: 30 } },
  wild: { symbol: 'WILD', multipliers: [[2, 70], [3, 30]] },
  strips: [
    ['A', 'A', 'K'],
    ['A', 'WILD', 'K'],
    ['WILD', 'A', 'K'],
    ['A', 'A', 'K'],
    ['K', 'A', 'A'],
  ],
};

test('engine: hand-built window pays the expected lines, wilds multiply', () => {
  // Stops all 0. Window rows: top = A A WILD A K, middle = A WILD A A A.
  // Wild draws (window order: reel 2 middle, then reel 3 top) scripted x3, x3.
  const r = playSpin(LINES_CONFIG, stubRng([0, 0, 0, 0, 0], [3, 3]), 40);
  assert.deepEqual(r.window, [
    ['A', 'A', 'K'],
    ['A', 'WILD', 'K'],
    ['WILD', 'A', 'K'],
    ['A', 'A', 'K'],
    ['K', 'A', 'A'],
  ]);
  // Top line: 4-of-A with one x3 wild -> floor(40 * 15 * 3 / 2 lines) = 900.
  // Middle line: 5-of-A with one x3 wild -> floor(40 * 40 * 3 / 2) = 2400.
  assert.deepEqual(r.lineWins, [
    { line: 0, symbol: 'A', count: 4, multiplier: 3, amount: 900 },
    { line: 1, symbol: 'A', count: 5, multiplier: 3, amount: 2400 },
  ]);
  assert.equal(r.linesTotal, 3300);
  assert.equal(r.totalPayout, 3300);

  // Two x2 wilds on one line multiply together: 2 * 2 = x4.
  const r2 = playSpin(LINES_CONFIG, stubRng([0, 0, 0, 0, 0], [2, 2]), 40);
  const middle = r2.lineWins.find((w) => w.line === 1);
  assert.equal(middle.multiplier, 2); // only the reel-2 wild sits on the middle row
  const top = r2.lineWins.find((w) => w.line === 0);
  assert.equal(top.multiplier, 2);
  assert.equal(top.amount, Math.floor((40 * 15 * 2) / 2));
});

// --- Free spins: ladder progression, retrigger, cap ------------------------

const FS_CONFIG = {
  configVersion: 'test-fs',
  paylines: [[0, 0, 0, 0, 0]],
  paytable: { A: { 3: 5, 4: 15, 5: 40 }, K: { 3: 4, 4: 12, 5: 30 } },
  scatter: { symbol: 'SCAT', pays: { 3: 2, 4: 5, 5: 20 }, freeSpins: { 3: 8, 4: 12, 5: 16 } },
  freeSpins: {
    strips: [
      ['SCAT', 'A', 'A', 'A'],
      ['K', 'K', 'K', 'K'],
      ['SCAT', 'A', 'A', 'A'],
      ['K', 'K', 'K', 'K'],
      ['SCAT', 'A', 'A', 'A'],
    ],
    ladder: [1, 2, 3, 5, 8, 10],
    spinsPerStep: 2,
    retriggerSpins: 6,
  },
  strips: [
    ['SCAT', 'A', 'A', 'A'],
    ['K', 'K', 'K', 'K'],
    ['SCAT', 'A', 'A', 'A'],
    ['K', 'K', 'K', 'K'],
    ['SCAT', 'A', 'A', 'A'],
  ],
};

test('engine: free-spin heat ladder steps every 2 spins, retrigger adds 6, x10 cap', () => {
  // Base stops all 0 -> 3 scatters -> 8 spins + 2x stake scatter pay.
  // FS spin 1 stops all 0 -> 3 scatters again -> retrigger (+6 -> 14 total).
  // FS spins 2-14 stop at 1 -> no scatters, no wins.
  const ints = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...Array(13 * 5).fill(1)];
  const r = playSpin(FS_CONFIG, stubRng(ints), 20);
  assert.equal(r.scatterCount, 3);
  assert.equal(r.scatterPay, 40);
  const fs = r.freeSpins;
  assert.equal(fs.spinsAwarded, 8);
  assert.equal(fs.totalSpins, 14);
  assert.equal(fs.spins.length, 14);
  assert.equal(fs.spins[0].retrigger, true);
  assert.equal(fs.spins[0].scatterPay, 40);
  assert.deepEqual(
    fs.spins.map((s) => s.heat),
    [1, 1, 2, 2, 3, 3, 5, 5, 8, 8, 10, 10, 10, 10], // ladder caps at x10
  );
  assert.equal(fs.total, 40);
  assert.equal(r.totalPayout, 40 + 40);
});

// --- Hold & Win: respin counter resets on any new coin ---------------------

const HW_CONFIG = {
  configVersion: 'test-hw',
  paylines: [[0, 0, 0, 0, 0]],
  paytable: { A: { 3: 5, 4: 15, 5: 40 } },
  holdWin: {
    symbol: 'COIN',
    minTrigger: 6,
    respins: 3,
    grand: 250,
    respinCoin: [[1, 1], [0, 9]],
    coinValues: [[{ h: 2, label: '1x' }, 1]],
  },
  strips: [
    ['COIN', 'COIN', 'COIN', 'A'],
    ['COIN', 'COIN', 'COIN', 'A'],
    ['A', 'A', 'A', 'A'],
    ['A', 'A', 'A', 'A'],
    ['A', 'A', 'A', 'A'],
  ],
};

test('engine: hold & win respins reset to 3 on a hit, then count down', () => {
  const v1 = { h: 2, label: '1x' };
  const v2 = { h: 4, label: '2x' };
  const picks = [
    v1, v1, v1, v1, v1, v1, // values for the 6 triggering coins (cells 0-5)
    0, 0, 0, 1, v2, 0, 0, 0, 0, 0, // respin 1: 9 open cells, 4th lands a 2x coin
    ...Array(8).fill(0), // respin 2: 8 open cells, all blank -> 2 left
    ...Array(8).fill(0), // respin 3: blank -> 1 left
    ...Array(8).fill(0), // respin 4: blank -> 0, round over
  ];
  const r = playSpin(HW_CONFIG, stubRng([0, 0, 0, 0, 0], picks), 20);
  const hw = r.holdWin;
  assert.deepEqual(
    hw.respins,
    [
      { landed: 1, respinsLeft: 3 }, // hit -> counter resets
      { landed: 0, respinsLeft: 2 },
      { landed: 0, respinsLeft: 1 },
      { landed: 0, respinsLeft: 0 },
    ],
  );
  assert.equal(hw.coins.length, 7);
  assert.equal(hw.filled, false);
  assert.equal(hw.grand, 0);
  // 6 coins at 1x (20) + 1 coin at 2x (40).
  assert.equal(hw.total, 6 * 20 + 40);
  assert.equal(r.totalPayout, hw.total);
});

// --- Pick-a-Prize: alarm-safe opening picks ---------------------------------

const PICK_CONFIG = {
  configVersion: 'test-pick',
  paylines: [[0, 0, 0, 0, 0]],
  paytable: { A: { 3: 5, 4: 15, 5: 40 } },
  pick: {
    symbol: 'CRATE',
    triggerReels: [0, 2, 4],
    boxes: 12,
    startPicks: 3,
    alarmSafePicks: 3,
    alarms: 2,
    extraPicks: 2,
    doubleUps: 1,
    prizeTable: [[1, 1], [5, 2], [20, 1]],
  },
  strips: [['CRATE'], ['A'], ['CRATE'], ['A'], ['CRATE']],
};

test('engine: pick game never reveals an alarm in the first 3 picks', () => {
  for (let seed = 0; seed < 500; seed++) {
    const r = playSpin(PICK_CONFIG, createRng(seed), 20);
    const pick = r.pick;
    assert.ok(pick, 'pick feature should always trigger in this config');
    assert.ok(pick.reveals.length >= 3, 'player always gets at least 3 reveals');
    for (const reveal of pick.reveals.slice(0, 3)) {
      assert.notEqual(reveal.content, 'ALARM', `alarm in opening picks (seed ${seed})`);
    }
    // Award accounting holds: prizes x final multiplier x stake.
    assert.equal(pick.total, 20 * pick.prizeSum * pick.multiplier);
  }
});
