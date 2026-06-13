// "Vault Crack" Pick-a-Prize — interactive server session.
//
// When a base slots spin triggers the pick bonus, the engine builds the box
// LAYOUT (the same RNG draws it always did) but no longer auto-resolves the
// award. We stash that layout in a short-lived in-memory session keyed by
// playerId (the blackjack.js pattern) and let the player reveal boxes one at a
// time via /pick/choose. The base-game + scatter + free-spins + hold&win
// components are credited immediately by the spin route; ONLY the pick award
// is deferred to round end.
//
// Reconciliation: the spin route records the audit `spins` row with the
// base-only payout (pick excluded). When the round ends we credit the actual
// pick award through the ledger (game 'slots', type 'payout') AND bump that
// same spins row's payout by the award (db.addSpinPayout). One row per spin,
// so SUM(spins.payout) still equals total slots ledger credits — the award
// can differ from the engine's auto-resolve total because real player choices
// (early alarm, extra picks) change it, and the stored row reflects what was
// actually paid.
//
// Abandoned-session policy: a live pick session is forfeited (resolved with
// the prizes banked so far, alarm treated as not-yet-hit -> player keeps what
// they opened) the next time the same player starts a new spin, or it is
// cleared on server restart (in-memory only). Forfeiting still credits +
// reconciles whatever was revealed, so the ledger never drifts.

import { getPlayer, applyTransaction, addSpinPayout } from './db.js';
import { resolvePick } from './slots2/engine.js';

function gameError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.expose = true;
  return err;
}

const sessions = new Map(); // playerId -> session

/** Is there a live (unresolved) pick session for this player? */
export function hasActiveSession(playerId) {
  const s = sessions.get(playerId);
  return Boolean(s && !s.done);
}

/**
 * Open a session from a triggered (deferred) spin. The caller passes the
 * engine-built `layout` (from result.pick.layout — same RNG draws the engine
 * always made) plus the compiled config and the audit context needed to
 * reconcile the ledger when the round ends.
 */
export function startSession(playerId, { compiled, layout, stake, spinId }) {
  const existing = sessions.get(playerId);
  if (existing && !existing.done) {
    // Caller must forfeit/resolve the live round first — never two at once.
    throw gameError('PICK_IN_PROGRESS', 'Finish your current Vault Crack first');
  }
  sessions.set(playerId, {
    compiled,
    layout, // array of box contents — NEVER sent to the client unopened
    stake,
    spinId,
    picked: [], // box indexes opened, in order
    done: false,
  });
  return publicState(playerId);
}

/** Derive picks remaining / running total from the revealed boxes so far. */
function resolveSoFar(session) {
  const { compiled, layout, picked, stake } = session;
  return resolvePick(compiled, layout, picked, stake);
}

/**
 * What the client is allowed to see. Crucially: only OPENED boxes appear, each
 * with its revealed content; unopened box contents are never included.
 */
function publicState(playerId, extra = {}) {
  const session = sessions.get(playerId);
  if (!session) throw gameError('NO_PICK', 'No pick round in progress');
  const r = resolveSoFar(session);
  const p = session.compiled.pick;
  // picks remaining = startPicks + extraPicks revealed - boxes opened, but the
  // resolver already accounts for EXTRA_PICK; recompute from its reveal log.
  let picks = p.startPicks;
  for (const rev of r.reveals) {
    picks--;
    if (rev.content === 'EXTRA_PICK') picks++;
  }
  const finished = r.alarmHit || picks <= 0;
  return {
    boxes: p.boxes,
    revealed: r.reveals, // opened boxes only — each { box, content, mult? }
    picksRemaining: Math.max(picks, 0),
    multiplier: r.multiplier,
    runningTotal: r.total,
    prizeSum: r.prizeSum,
    alarmHit: r.alarmHit,
    finished,
    done: session.done,
    stake: session.stake,
    ...extra,
  };
}

/** Read-only resume view. */
export function getState(playerId) {
  if (!sessions.has(playerId)) throw gameError('NO_PICK', 'No pick round in progress');
  return publicState(playerId);
}

/**
 * Reveal exactly one box. Validates the session is live, the box is in range
 * and not already opened, and that picks remain. If this reveal ends the round
 * (alarm or last pick), credit + reconcile and clear the session.
 */
export function choose(playerId, boxIndex) {
  const session = sessions.get(playerId);
  if (!session || session.done) throw gameError('NO_PICK', 'No pick round in progress');
  const p = session.compiled.pick;
  if (!Number.isInteger(boxIndex) || boxIndex < 0 || boxIndex >= p.boxes) {
    throw gameError('BAD_BOX', `boxIndex must be 0..${p.boxes - 1}`);
  }
  if (session.picked.includes(boxIndex)) {
    throw gameError('BOX_OPEN', 'That box is already open');
  }
  // Must have picks left before this reveal.
  const before = resolveSoFar(session);
  let picksLeft = p.startPicks;
  for (const rev of before.reveals) {
    picksLeft--;
    if (rev.content === 'EXTRA_PICK') picksLeft++;
  }
  if (before.alarmHit || picksLeft <= 0) {
    throw gameError('PICK_OVER', 'No picks remaining');
  }

  session.picked.push(boxIndex);
  const after = publicState(playerId);
  if (after.finished) return finish(playerId);
  return after;
}

/** Credit the pick award, reconcile the audit row, clear the session. */
function finish(playerId) {
  const session = sessions.get(playerId);
  const r = resolveSoFar(session);
  const award = r.total;
  session.done = true;
  let balance;
  if (award > 0) {
    balance = applyTransaction(playerId, award, 'payout', 'slots');
    addSpinPayout(session.spinId, award); // keep SUM(spins.payout) == ledger
  } else {
    balance = getPlayer(playerId).balance;
  }
  const state = publicState(playerId, { award, balance, done: true });
  sessions.delete(playerId);
  return state;
}

/**
 * Forfeit any live session for this player, banking whatever was revealed.
 * Called before a new spin so a walked-away round still reconciles. Returns
 * true if a session was resolved.
 */
export function forfeitIfAny(playerId) {
  const session = sessions.get(playerId);
  if (!session || session.done) return false;
  finish(playerId);
  return true;
}
