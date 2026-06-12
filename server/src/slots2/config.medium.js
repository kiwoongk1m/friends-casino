// Slots 2.0 "Midnight Vault" — medium-volatility config (the default profile).
//
// Everything tunable lives here; the engine is config-driven and never needs
// to change to rebalance. Numbers are tuned by scripts/slots2-rtp.mjs against
// the acceptance gates in docs/slots-3x5-upgrade.md:
//   RTP 96.0% +/-0.3 - hit frequency 22-28% - component split 61/15/7/9/4
//   (base lines / free spins / pick / hold&win / scatter) within +/-1.5pp.

const SEV = 'SEV'; // 7-seven
const BAG = 'BAG'; // money bag
const DIA = 'DIA'; // diamond
const KEY = 'KEY'; // golden key
const A = 'A';
const K = 'K';
const Q = 'Q';
const J = 'J';
const T = 'T'; // "10"
const WILD = 'WILD'; // joker, reels 2-4 only, carries x2/x3
const SCAT = 'SCAT'; // alarm — scatter, pays anywhere, triggers free spins
const CRATE = 'CRATE'; // loot crate — reels 1/3/5, triggers Pick-a-Prize
const COIN = 'COIN'; // coin — 6+ triggers Hold & Win

/**
 * Deterministic strip builder. `entries` ([symbol, count] pairs) are placed
 * maximally spread along the strip (each symbol at evenly spaced offsets, a
 * prime phase per symbol to de-align them); `blocks` (arrays of symbols) are
 * then spliced in whole at evenly spaced positions — that's how stacked
 * wilds and coin clusters get onto a reel. No RNG: same input, same strip.
 */
function buildStrip(entries, blocks = []) {
  const total = entries.reduce((n, [, count]) => n + count, 0);
  const strip = new Array(total).fill(null);
  // Rarest symbols first: they get exact even spacing (scatters/coins/wilds
  // must not bunch up — it would warp trigger rates); abundant low symbols
  // fill the leftover holes, where spacing barely matters.
  const order = [...entries].sort((a, b) => a[1] - b[1]);
  order.forEach(([symbol, count], k) => {
    const phase = (k * 7919) % total;
    for (let i = 0; i < count; i++) {
      let pos = (Math.floor(((i + 0.5) * total) / count) + phase) % total;
      while (strip[pos] !== null) pos = (pos + 1) % total;
      strip[pos] = symbol;
    }
  });
  blocks.forEach((block, k) => {
    const at = Math.floor(((k + 0.5) * strip.length) / blocks.length);
    strip.splice(at, 0, ...block);
  });
  return strip;
}

// Coin clustering: singles are spread via entries; doubles/triples are blocks
// so a single window can show 2-3 coins — that's what makes 6+ reachable.
const coinBlocks = () => [
  [COIN, COIN],
  [COIN, COIN],
  [COIN, COIN],
  [COIN, COIN],
  [COIN, COIN, COIN],
  [COIN, COIN, COIN],
];

// ---------------------------------------------------------------------------
// Base-game strips (one weighted strip per reel, length 360 each).
// Low-symbol counts are the fine RTP knob; premium counts set the feel;
// SCAT/CRATE/COIN counts set the feature trigger rates.
// ---------------------------------------------------------------------------

const BASE_STRIPS = [
  // Reel 1 — crates, coins, scatters; no wilds.
  buildStrip(
    [
      [SEV, 22], [BAG, 28], [DIA, 32], [KEY, 34],
      [A, 39], [K, 38], [Q, 37], [J, 36], [T, 33],
      [SCAT, 11], [CRATE, 19], [COIN, 17],
    ],
    coinBlocks(),
  ),
  // Reel 2 — wilds (singles + 1 stacked block), coins, scatters.
  buildStrip(
    [
      [SEV, 22], [BAG, 28], [DIA, 33], [KEY, 34],
      [A, 38], [K, 38], [Q, 35], [J, 35], [T, 32],
      [SCAT, 10], [WILD, 20], [COIN, 18],
    ],
    [...coinBlocks(), [WILD, WILD, WILD]],
  ),
  // Reel 3 — wilds, crates, coins, scatters (busiest reel).
  buildStrip(
    [
      [SEV, 19], [BAG, 25], [DIA, 30], [KEY, 32],
      [A, 37], [K, 36], [Q, 33], [J, 33], [T, 31],
      [SCAT, 10], [CRATE, 19], [WILD, 20], [COIN, 18],
    ],
    [...coinBlocks(), [WILD, WILD, WILD]],
  ),
  // Reel 4 — mirror of reel 2.
  buildStrip(
    [
      [SEV, 22], [BAG, 28], [DIA, 33], [KEY, 34],
      [A, 38], [K, 38], [Q, 35], [J, 35], [T, 32],
      [SCAT, 10], [WILD, 20], [COIN, 18],
    ],
    [...coinBlocks(), [WILD, WILD, WILD]],
  ),
  // Reel 5 — mirror of reel 1.
  buildStrip(
    [
      [SEV, 22], [BAG, 28], [DIA, 32], [KEY, 34],
      [A, 39], [K, 38], [Q, 37], [J, 36], [T, 33],
      [SCAT, 11], [CRATE, 19], [COIN, 17],
    ],
    coinBlocks(),
  ),
];

// ---------------------------------------------------------------------------
// Free-spin strips: no crates/coins (bonuses don't nest), more wilds, and a
// scatter density that sets the retrigger rate. Tuned so an average round
// lands the ~15% RTP budget at the 1/180 trigger rate.
// ---------------------------------------------------------------------------

const fsOuterReel = () =>
  buildStrip([
    [SEV, 18], [BAG, 22], [DIA, 26], [KEY, 30],
    [A, 54], [K, 52], [Q, 51], [J, 50], [T, 45],
    [SCAT, 12],
  ]);
const fsWildReel = (wilds) =>
  buildStrip(
    [
      [SEV, 16], [BAG, 20], [DIA, 24], [KEY, 28],
      [A, 46], [K, 46], [Q, 44], [J, 44], [T, 40],
      [SCAT, 12], [WILD, wilds],
    ],
    [[WILD, WILD, WILD]],
  );

const FS_STRIPS = [fsOuterReel(), fsWildReel(26), fsWildReel(25), fsWildReel(26), fsOuterReel()];

const coin = (h, label) => ({ h, label }); // h = value in half-stake units

export default {
  configVersion: 'medium-1',

  // Display names for the UI stage — the engine itself never reads these.
  display: {
    SEV: '7️⃣', BAG: '💰', DIA: '💎', KEY: '🗝️',
    A: 'A', K: 'K', Q: 'Q', J: 'J', T: '10',
    WILD: '🃏', SCAT: '🚨', CRATE: '🧰', COIN: '🪙',
  },

  // 20 fixed paylines (row per reel, 0=top) — copied exactly from the design doc.
  paylines: [
    [1, 1, 1, 1, 1], [0, 0, 0, 0, 0], [2, 2, 2, 2, 2], [0, 1, 2, 1, 0],
    [2, 1, 0, 1, 2], [0, 0, 1, 0, 0], [2, 2, 1, 2, 2], [1, 0, 0, 0, 1],
    [1, 2, 2, 2, 1], [0, 1, 1, 1, 0], [2, 1, 1, 1, 2], [1, 0, 1, 0, 1],
    [1, 2, 1, 2, 1], [0, 1, 0, 1, 0], [2, 1, 2, 1, 2], [1, 1, 0, 1, 1],
    [1, 1, 2, 1, 1], [0, 2, 0, 2, 0], [2, 0, 2, 0, 2], [0, 2, 2, 2, 0],
  ],

  // Line-bet multipliers (total-stake multiplier = value / 20) — per the doc.
  paytable: {
    SEV: { 3: 25, 4: 100, 5: 500 },
    BAG: { 3: 15, 4: 60, 5: 250 },
    DIA: { 3: 12, 4: 40, 5: 150 },
    KEY: { 3: 10, 4: 30, 5: 100 },
    A: { 3: 5, 4: 15, 5: 40 },
    K: { 3: 4, 4: 12, 5: 30 },
    Q: { 3: 3, 4: 8, 5: 20 },
    J: { 3: 3, 4: 8, 5: 20 },
    T: { 3: 2, 4: 6, 5: 15 },
  },

  wild: {
    symbol: WILD,
    reels: [1, 2, 3], // 0-indexed: reels 2-4 — enforced by strip composition
    multipliers: [
      [2, 70], // x2, 70%
      [3, 30], // x3, 30%
    ],
  },

  // Scatter pays are x total stake, anywhere; 3+ also triggers free spins.
  scatter: {
    symbol: SCAT,
    pays: { 3: 6, 4: 25, 5: 100 },
    freeSpins: { 3: 8, 4: 12, 5: 16 },
  },

  // "Heat Level" free spins: ladder steps every 2 spins, retrigger +6, x10 cap.
  freeSpins: {
    strips: FS_STRIPS,
    ladder: [1, 2, 3, 5, 8, 10],
    spinsPerStep: 2,
    retriggerSpins: 6,
  },

  // "Vault Crack" Pick-a-Prize: 12 boxes = 2 alarms + 2 extra picks +
  // 1 x2 multiplier + 7 prizes drawn from prizeTable (x stake each).
  pick: {
    symbol: CRATE,
    triggerReels: [0, 2, 4],
    boxes: 12,
    startPicks: 3,
    alarmSafePicks: 3,
    alarms: 2,
    extraPicks: 2,
    doubleUps: 1,
    prizeTable: [
      [1, 16], [2, 14], [3, 16], [4, 12], [5, 16],
      [8, 12], [10, 10], [15, 5], [20, 3],
    ],
  },

  // "Lockdown" Hold & Win: 6+ coins trigger; 3 respins, reset on a hit;
  // fill all 15 for the GRAND. Coin values are in half-stake units.
  holdWin: {
    symbol: COIN,
    minTrigger: 6,
    respins: 3,
    grand: 250, // x total stake
    respinCoin: [
      [1, 6], // coin
      [0, 94], // blank
    ],
    coinValues: [
      [coin(1, '0.5x'), 390],
      [coin(2, '1x'), 260],
      [coin(3, '1.5x'), 110],
      [coin(4, '2x'), 130],
      [coin(6, '3x'), 80],
      [coin(10, '5x'), 45],
      [coin(20, '10x'), 17],
      [coin(50, '25x'), 3],
      [coin(40, 'MINI'), 10],
      [coin(100, 'MINOR'), 3],
      [coin(400, 'MAJOR'), 1],
    ],
  },

  strips: BASE_STRIPS,
};
