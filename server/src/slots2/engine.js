// Slots 2.0 "Midnight Vault" — pure, config-driven 3x5/20-line engine.
//
// playSpin(config, rng, stake) -> SpinResult. No I/O, no globals, no Date —
// the injected rng is the only source of nondeterminism, so a stored
// (seed, configVersion, stake) triple replays any spin exactly.
//
// All amounts are integer tokens, rounded down per the design doc:
//   line win   = floor(stake * pay * wildMult * heat / paylineCount)
//   scatter    = stake * pays[count]            (pays are integer x stake)
//   coin value = floor(stake * halfUnits / 2)   (table is in 0.5x-stake units)
//
// RNG consumption order (fixed — determinism depends on it):
//   1. five reel stops  2. wild multipliers (window order)
//   3. free spins, spin by spin (stops, then wild mults)
//   4. Pick-a-Prize (prize draws, shuffle, alarm-safe swaps)
//   5. Hold & Win (initial coin values in cell order, then per-respin:
//      coin/blank gate per open cell, value draw on a coin)
//
// Bonuses do not nest: free-spin reels carry no crates/coins, and crate/coin
// triggers are only evaluated on the base spin.

import { compileTable } from './rng.js';

const REELS = 5;
const ROWS = 3;
const CELLS = REELS * ROWS;

const compiled = new WeakMap();

function compileStrips(strips, idOf) {
  return strips.map((strip) =>
    Uint8Array.from(strip, (name) => {
      const id = idOf.get(name);
      if (id === undefined) throw new Error(`unknown symbol on strip: ${name}`);
      return id;
    }),
  );
}

function compile(config) {
  let c = compiled.get(config);
  if (c) return c;

  const names = Object.keys(config.paytable); // paying symbols get the low ids
  const idOf = new Map(names.map((n, i) => [n, i]));
  const payingCount = names.length;
  const addSymbol = (name) => {
    if (name == null) return -1;
    if (!idOf.has(name)) {
      idOf.set(name, names.length);
      names.push(name);
    }
    return idOf.get(name);
  };
  const wildId = addSymbol(config.wild?.symbol);
  const scatId = addSymbol(config.scatter?.symbol);
  const crateId = addSymbol(config.pick?.symbol);
  const coinId = addSymbol(config.holdWin?.symbol);

  // pay[symbolId * 6 + count] = line-bet multiplier
  const pay = new Float64Array(names.length * 6);
  for (const [sym, byCount] of Object.entries(config.paytable)) {
    for (const [count, value] of Object.entries(byCount)) {
      pay[idOf.get(sym) * 6 + Number(count)] = value;
    }
  }

  // Paylines as flat window indexes (cell = reel * 3 + row).
  const lines = config.paylines.map((rows) => rows.map((row, reel) => reel * ROWS + row));

  const scatterPays = new Array(6).fill(0);
  const scatterSpins = new Array(6).fill(0);
  if (config.scatter) {
    for (const [k, v] of Object.entries(config.scatter.pays ?? {})) scatterPays[k] = v;
    for (const [k, v] of Object.entries(config.scatter.freeSpins ?? {})) scatterSpins[k] = v;
  }

  c = {
    names,
    payingCount,
    wildId,
    scatId,
    crateId,
    coinId,
    pay,
    lines,
    lineDiv: config.paylines.length,
    strips: compileStrips(config.strips, idOf),
    wildMultTable: config.wild ? compileTable(config.wild.multipliers) : null,
    scatterPays,
    scatterSpins,
    fs: config.freeSpins
      ? {
          strips: compileStrips(config.freeSpins.strips, idOf),
          ladder: config.freeSpins.ladder,
          spinsPerStep: config.freeSpins.spinsPerStep,
          retriggerSpins: config.freeSpins.retriggerSpins,
        }
      : null,
    pick: config.pick
      ? {
          ...config.pick,
          prizeTable: compileTable(config.pick.prizeTable),
          prizeBoxes:
            config.pick.boxes - config.pick.alarms - config.pick.extraPicks - config.pick.doubleUps,
        }
      : null,
    hw: config.holdWin
      ? {
          ...config.holdWin,
          coinValues: compileTable(config.holdWin.coinValues),
          respinGate: compileTable(config.holdWin.respinCoin),
        }
      : null,
  };
  if (c.pick && c.pick.alarms > c.pick.boxes - c.pick.alarmSafePicks) {
    throw new Error('pick config: too many alarms to keep the first picks safe');
  }
  compiled.set(config, c);
  return c;
}

/** Spin one window: per-reel stop, window = stop + next two (wrapping). */
function spinCells(strips, rng) {
  const cells = new Array(CELLS);
  for (let r = 0; r < REELS; r++) {
    const strip = strips[r];
    const len = strip.length;
    const stop = rng.int(len);
    const base = r * ROWS;
    cells[base] = strip[stop];
    cells[base + 1] = strip[stop + 1 < len ? stop + 1 : stop + 1 - len];
    cells[base + 2] = strip[stop + 2 < len ? stop + 2 : stop + 2 - len];
  }
  return cells;
}

/** Draw a multiplier for every wild in the window (window order). */
function drawWildMults(c, cells, rng) {
  let mults = null;
  for (let i = 0; i < CELLS; i++) {
    if (cells[i] === c.wildId) {
      if (!mults) mults = new Array(CELLS).fill(1);
      mults[i] = rng.pick(c.wildMultTable);
    }
  }
  return mults;
}

/**
 * Evaluate all paylines. Highest win per line only; wilds substitute for the
 * anchor symbol (reel 1 never holds a wild in real configs, so the anchor
 * pins the line's symbol) and their multipliers multiply together.
 */
function evalLines(c, cells, wildMults, stake, heat, out) {
  let total = 0;
  for (let li = 0; li < c.lines.length; li++) {
    const line = c.lines[li];
    const anchor = cells[line[0]];
    if (anchor >= c.payingCount) continue;
    let count = 1;
    let mult = 1;
    let best = 0; // pay * mult — maximizing this maximizes the token amount
    let bestCount = 0;
    let bestMult = 1;
    for (let p = 1; p < REELS; p++) {
      const v = cells[line[p]];
      if (v === anchor) count++;
      else if (v === c.wildId) {
        count++;
        mult *= wildMults[line[p]];
      } else break;
      if (count >= 3) {
        const raw = c.pay[anchor * 6 + count] * mult;
        if (raw > best) {
          best = raw;
          bestCount = count;
          bestMult = mult;
        }
      }
    }
    if (best > 0) {
      const amount = Math.floor((stake * best * heat) / c.lineDiv);
      if (amount > 0) {
        out.push({
          line: li,
          symbol: c.names[anchor],
          count: bestCount,
          multiplier: bestMult,
          amount,
        });
        total += amount;
      }
    }
  }
  return total;
}

function windowNames(c, cells) {
  const win = new Array(REELS);
  for (let r = 0; r < REELS; r++) {
    const base = r * ROWS;
    win[r] = [c.names[cells[base]], c.names[cells[base + 1]], c.names[cells[base + 2]]];
  }
  return win;
}

/**
 * Per-cell wild multiplier list (cell = reel * 3 + row) for the UI's ×2/×3
 * badges. Pure presentation data derived from already-drawn multipliers — it
 * consumes no RNG, so adding it to a result is outcome-neutral.
 */
function wildBadges(c, cells, wildMults) {
  const wilds = [];
  if (wildMults) {
    for (let i = 0; i < CELLS; i++) {
      if (cells[i] === c.wildId) wilds.push({ cell: i, multiplier: wildMults[i] });
    }
  }
  return wilds;
}

const countOf = (cells, id) => {
  let n = 0;
  for (let i = 0; i < CELLS; i++) if (cells[i] === id) n++;
  return n;
};

/** "Heat Level" free spins: resolved eagerly, spin by spin. */
function playFreeSpins(c, rng, stake, spinsAwarded) {
  const { ladder, spinsPerStep, retriggerSpins } = c.fs;
  const spins = [];
  let totalSpins = spinsAwarded;
  let total = 0;
  for (let i = 0; i < totalSpins; i++) {
    const heat = ladder[Math.min(Math.floor(i / spinsPerStep), ladder.length - 1)];
    const cells = spinCells(c.fs.strips, rng);
    const wildMults = drawWildMults(c, cells, rng);
    const lineWins = [];
    const linesTotal = evalLines(c, cells, wildMults, stake, heat, lineWins);
    const scatterCount = Math.min(countOf(cells, c.scatId), 5);
    const scatterPay = scatterCount >= 3 ? stake * c.scatterPays[scatterCount] : 0;
    const retrigger = scatterCount >= 3;
    if (retrigger) totalSpins += retriggerSpins;
    const amount = linesTotal + scatterPay;
    total += amount;
    spins.push({
      window: windowNames(c, cells),
      wilds: wildBadges(c, cells, wildMults),
      heat,
      lineWins,
      linesTotal,
      scatterCount,
      scatterPay,
      retrigger,
      amount,
    });
  }
  return { spinsAwarded, totalSpins, spins, total };
}

const ALARM = 'ALARM';
const EXTRA_PICK = 'EXTRA_PICK';
const DOUBLE = 'DOUBLE';

/**
 * Map one box's raw content to its reveal descriptor (what the client sees for
 * an *opened* box). Numeric contents are stake-multiplier prizes.
 */
function revealOf(item) {
  return typeof item === 'number' ? { content: 'PRIZE', mult: item } : { content: item };
}

/**
 * Build the "Vault Crack" box layout: shuffle the contents up front with alarms
 * forced out of the first `alarmSafePicks` reveals. This is the ONLY part that
 * consumes RNG (prize draws, shuffle, alarm-safe swaps) and its draw order is
 * fixed — the player's choice of which box to open is cosmetic and EV is
 * pick-order-independent. `layout` is a plain array of box contents (ALARM /
 * EXTRA_PICK / DOUBLE / number); index 0.. = box index.
 */
export function buildPickLayout(c, rng) {
  const p = c.pick;
  const contents = [];
  for (let i = 0; i < p.alarms; i++) contents.push(ALARM);
  for (let i = 0; i < p.extraPicks; i++) contents.push(EXTRA_PICK);
  for (let i = 0; i < p.doubleUps; i++) contents.push(DOUBLE);
  for (let i = 0; i < p.prizeBoxes; i++) contents.push(rng.pick(p.prizeTable));
  rng.shuffle(contents);
  // Alarm-safe opening: bump any alarm out of the first picks.
  for (let i = 0; i < p.alarmSafePicks; i++) {
    while (contents[i] === ALARM) {
      const j = p.alarmSafePicks + rng.int(p.boxes - p.alarmSafePicks);
      if (contents[j] !== ALARM) {
        contents[i] = contents[j];
        contents[j] = ALARM;
      }
    }
  }
  return contents;
}

/**
 * Pure resolver: replay a sequence of opened box indexes against a layout.
 * No RNG, no I/O — given (layout, pickedIndexes) the award is fully determined.
 * `startPicks` defaults to the config value; EXTRA_PICK boxes grant +1, DOUBLE
 * boxes double the final multiplier, ALARM ends the round immediately.
 * Returns the same shape `playPick` used to: { reveals, prizeSum, multiplier,
 * alarmHit, total }. `pickedIndexes` must reference distinct, in-range boxes.
 */
export function resolvePick(c, layout, pickedIndexes, stake) {
  const p = c.pick;
  const reveals = [];
  let picks = p.startPicks;
  let prizeSum = 0;
  let multiplier = 1;
  let alarmHit = false;
  for (const idx of pickedIndexes) {
    if (picks <= 0) break;
    const item = layout[idx];
    picks--;
    if (item === ALARM) {
      alarmHit = true;
      reveals.push({ box: idx, ...revealOf(item) });
      break;
    }
    if (item === EXTRA_PICK) picks++;
    else if (item === DOUBLE) multiplier *= 2;
    else prizeSum += item;
    reveals.push({ box: idx, ...revealOf(item) });
  }
  const total = stake * prizeSum * multiplier;
  return { reveals, prizeSum, multiplier, alarmHit, total };
}

/**
 * Auto-resolve mode (the engine default): open boxes in layout order, which —
 * because the layout is already shuffled and alarm-safe — reproduces the
 * legacy behaviour bit-for-bit. The live server overrides this with real
 * player picks via buildPickLayout + resolvePick.
 */
function playPick(c, rng, stake) {
  const layout = buildPickLayout(c, rng);
  const order = layout.map((_, i) => i); // open boxes 0,1,2,… in layout order
  const res = resolvePick(c, layout, order, stake);
  // Legacy reveals carried no box index; strip it so auto-resolved results
  // (replay/harness) stay byte-identical to the pre-refactor output.
  return { ...res, reveals: res.reveals.map(({ box, ...rest }) => rest) };
}

/** "Lockdown" Hold & Win: 3 respins, counter resets on any new coin. */
function playHoldWin(c, rng, stake, cells) {
  const hw = c.hw;
  const grid = new Array(CELLS).fill(null);
  let coins = 0;
  for (let i = 0; i < CELLS; i++) {
    if (cells[i] === c.coinId) {
      grid[i] = rng.pick(hw.coinValues);
      coins++;
    }
  }
  const respinLog = [];
  let respins = hw.respins;
  while (respins > 0 && coins < CELLS) {
    let landed = 0;
    for (let i = 0; i < CELLS; i++) {
      if (grid[i] === null && rng.pick(hw.respinGate) === 1) {
        grid[i] = rng.pick(hw.coinValues);
        coins++;
        landed++;
      }
    }
    respins = landed > 0 ? hw.respins : respins - 1;
    respinLog.push({ landed, respinsLeft: respins });
  }
  const filled = coins === CELLS;
  const coinList = [];
  let total = 0;
  for (let i = 0; i < CELLS; i++) {
    if (grid[i] !== null) {
      const amount = Math.floor((stake * grid[i].h) / 2);
      coinList.push({ cell: i, label: grid[i].label, amount });
      total += amount;
    }
  }
  const grand = filled ? stake * hw.grand : 0;
  total += grand;
  return { coins: coinList, respins: respinLog, filled, grand, total };
}

/** Expose the compiled (cached) config so a server can reuse its `pick` etc. */
export function compileConfig(config) {
  return compile(config);
}

/**
 * Play one full spin, with any triggered features fully resolved.
 * Returns a SpinResult; `totalPayout` is the sum of every component.
 *
 * options.deferPick (default false): when the pick bonus triggers, build the
 * box LAYOUT (consuming the exact same RNG draws as auto-resolution would) but
 * do NOT auto-resolve or add a pick award. The result carries
 * `result.pick = { deferred: true, layout }` and `totalPayout` excludes the
 * pick — the live server then drives an interactive round. RNG consumption is
 * byte-for-byte identical to the default, because only buildPickLayout draws
 * randomness; resolvePick is pure. Replay/harness use the default and stay
 * bit-compatible with previously stored seeds.
 */
export function playSpin(config, rng, stake, options = {}) {
  if (!Number.isInteger(stake) || stake <= 0) {
    throw new Error(`playSpin: stake must be a positive integer (got ${stake})`);
  }
  const c = compile(config);

  const cells = spinCells(c.strips, rng);
  const wildMults = drawWildMults(c, cells, rng);
  const lineWins = [];
  const linesTotal = evalLines(c, cells, wildMults, stake, 1, lineWins);

  const scatterCount = Math.min(countOf(cells, c.scatId), 5);
  const scatterPay = scatterCount >= 3 ? stake * c.scatterPays[scatterCount] : 0;

  // Per-cell wild multipliers (cell = reel * 3 + row) — presentation data for
  // the UI's x2/x3 badges; the math already consumed them via evalLines.
  const wilds = wildBadges(c, cells, wildMults);

  const result = {
    configVersion: config.configVersion,
    stake,
    window: windowNames(c, cells),
    wilds,
    lineWins,
    linesTotal,
    scatterCount,
    scatterPay,
    totalPayout: linesTotal + scatterPay,
  };

  if (c.fs && scatterCount >= 3 && c.scatterSpins[scatterCount] > 0) {
    result.freeSpins = playFreeSpins(c, rng, stake, c.scatterSpins[scatterCount]);
    result.totalPayout += result.freeSpins.total;
  }

  if (c.pick) {
    let onAll = true;
    for (const reel of c.pick.triggerReels) {
      const base = reel * ROWS;
      if (cells[base] !== c.crateId && cells[base + 1] !== c.crateId && cells[base + 2] !== c.crateId) {
        onAll = false;
        break;
      }
    }
    if (onAll) {
      if (options.deferPick) {
        // Build the layout (same RNG draws); defer the award to the live
        // interactive round. totalPayout intentionally excludes the pick.
        result.pick = { deferred: true, layout: buildPickLayout(c, rng) };
      } else {
        result.pick = playPick(c, rng, stake);
        result.totalPayout += result.pick.total;
      }
    }
  }

  if (c.hw && countOf(cells, c.coinId) >= c.hw.minTrigger) {
    result.holdWin = playHoldWin(c, rng, stake, cells);
    result.totalPayout += result.holdWin.total;
  }

  return result;
}
