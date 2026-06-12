import { randomInt } from 'node:crypto';
import { applyTransaction, getPlayer } from './db.js';

// ---------- tuning ----------

const BETTING_MS = 7000; // betting window
const INTERMISSION_MS = 3500; // pause after a crash before next betting phase
const TICK_MS = 100; // multiplier broadcast rate (~10x/sec)
const GROWTH_RATE = 0.14; // multiplier = e^(GROWTH_RATE * seconds) → ~2x at 5s, ~4x at 10s
const HOUSE_EDGE = 0.04;
const MAX_MULTIPLIER = 1000; // safety cap so a round can't run forever
const HISTORY_LEN = 10;

/**
 * Standard crash distribution with a house edge:
 *   r ~ uniform[0,1), crashPoint = (1 - EDGE) / (1 - r), floored to 2 decimals.
 * That gives P(crash >= m) = (1 - EDGE) / m, so cashing out at any target m
 * returns (1 - EDGE) of the stake in expectation — a flat ~4% house edge.
 * When r < EDGE the raw value lands below 1.00 → instant crash at 1.00x
 * (happens ~4% of rounds).
 */
function rollCrashPoint() {
  const r = randomInt(0, 2 ** 32) / 2 ** 32; // crypto-grade uniform [0,1)
  const raw = (1 - HOUSE_EDGE) / (1 - r);
  return Math.max(1, Math.min(MAX_MULTIPLIER, Math.floor(raw * 100) / 100));
}

function gameError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.expose = true; // sendError turns this into a 400 with the message
  return err;
}

/**
 * Single global crash round loop, shared by every connected client.
 * All timing and the multiplier are authoritative here; clients only render
 * what we broadcast ('crash:state' on phase/bet changes, 'crash:tick' while
 * the multiplier runs).
 */
export function createCrashGame(io, pushWallet) {
  let roundCounter = 0;
  let round = null; // { id, phase, crashPoint, bets, multiplier, startedAt, phaseEndsAt }
  let history = []; // last N crash points, newest first (in-memory only)
  let tickTimer = null;

  function snapshot() {
    return {
      roundId: round.id,
      phase: round.phase, // 'betting' | 'running' | 'crashed'
      multiplier: round.multiplier,
      crashPoint: round.phase === 'crashed' ? round.crashPoint : null,
      phaseEndsIn:
        round.phase === 'running'
          ? null
          : Math.max(0, round.phaseEndsAt - Date.now()),
      bets: [...round.bets.values()],
      history,
    };
  }

  function broadcast() {
    io.emit('crash:state', snapshot());
  }

  function startBetting() {
    round = {
      id: ++roundCounter,
      phase: 'betting',
      crashPoint: rollCrashPoint(), // decided up front, never revealed early
      bets: new Map(), // playerId -> { playerId, name, amount, cashedOut, payout }
      multiplier: 1,
      phaseEndsAt: Date.now() + BETTING_MS,
    };
    broadcast();
    setTimeout(startRunning, BETTING_MS);
  }

  function startRunning() {
    round.phase = 'running';
    round.startedAt = Date.now();
    broadcast();
    tickTimer = setInterval(tick, TICK_MS);
  }

  function tick() {
    const seconds = (Date.now() - round.startedAt) / 1000;
    const m = Math.exp(GROWTH_RATE * seconds);
    // Auto cash-outs are settled before the crash check so that any target
    // strictly below the crash point always pays — even when a single tick
    // jumps past both the target and the crash point. We credit at the
    // player's *target*, not the (possibly higher) tick value: the target is
    // the price they locked in, and P(surviving to the target) already makes
    // paying exactly that amount fair. A target equal to the crash point
    // busts (the round crashes "at" that multiplier), same as manual play.
    const settled = settleAutoCashouts(m);
    if (m >= round.crashPoint) return crash();
    round.multiplier = Math.floor(m * 100) / 100;
    if (settled) broadcast();
    io.emit('crash:tick', { multiplier: round.multiplier });
  }

  /** Returns true if any bet was auto-cashed this tick. */
  function settleAutoCashouts(m) {
    let settled = false;
    for (const bet of round.bets.values()) {
      if (bet.cashedOut !== null || bet.auto === null) continue;
      if (bet.auto <= m && bet.auto < round.crashPoint) {
        const payout = Math.floor(bet.amount * bet.auto);
        const balance = applyTransaction(bet.playerId, payout, 'payout', 'crash');
        bet.cashedOut = bet.auto;
        bet.payout = payout;
        pushWallet(bet.playerId, balance);
        settled = true;
      }
    }
    return settled;
  }

  function crash() {
    clearInterval(tickTimer);
    round.phase = 'crashed';
    round.multiplier = round.crashPoint;
    round.phaseEndsAt = Date.now() + INTERMISSION_MS;
    history = [round.crashPoint, ...history].slice(0, HISTORY_LEN);
    broadcast();
    setTimeout(startBetting, INTERMISSION_MS);
  }

  /** Debit immediately; one bet per player per round, betting phase only. */
  function placeBet(playerId, amount, autoCashout = null) {
    if (round.phase !== 'betting')
      throw gameError('BAD_PHASE', 'Betting is closed — wait for the next round');
    if (round.bets.has(playerId))
      throw gameError('ALREADY_BET', 'One bet per round');
    const player = getPlayer(playerId);
    if (!player) throw gameError('NOT_FOUND', 'Player not found');
    // Overdraft check + ledger entry happen atomically here.
    const balance = applyTransaction(playerId, -amount, 'bet', 'crash');
    round.bets.set(playerId, {
      playerId,
      name: player.name,
      amount,
      auto: autoCashout, // optional auto cash-out target (> 1.00), or null
      cashedOut: null, // multiplier at cashout, or null while riding
      payout: null,
    });
    pushWallet(playerId, balance);
    broadcast();
    return { balance, roundId: round.id };
  }

  /** Credit bet × the server's current multiplier — never a client value. */
  function cashOut(playerId) {
    if (round.phase !== 'running')
      throw gameError('BAD_PHASE', 'No round in progress');
    const bet = round.bets.get(playerId);
    if (!bet) throw gameError('NO_BET', 'You have no bet this round');
    if (bet.cashedOut !== null)
      throw gameError('ALREADY_CASHED', 'Already cashed out');
    const multiplier = round.multiplier;
    const payout = Math.floor(bet.amount * multiplier);
    const balance = applyTransaction(playerId, payout, 'payout', 'crash');
    bet.cashedOut = multiplier;
    bet.payout = payout;
    pushWallet(playerId, balance);
    broadcast();
    return { balance, payout, multiplier };
  }

  // Late joiners ask for the current state instead of waiting for a broadcast.
  io.on('connection', (socket) => {
    socket.on('crash:subscribe', () => socket.emit('crash:state', snapshot()));
  });

  startBetting();
  return { placeBet, cashOut };
}
