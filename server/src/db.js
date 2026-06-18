import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

// DATA_DIR lets the host point SQLite at a mounted persistent volume (e.g. a
// Render Disk / Railway or Fly Volume) so wallets survive redeploys. Unset in
// dev → the repo-local server/data folder, same as before.
const dataDir = process.env.DATA_DIR
  ? process.env.DATA_DIR
  : join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
mkdirSync(dataDir, { recursive: true });

export const db = new DatabaseSync(join(dataDir, 'casino.db'));

db.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS players (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    balance    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- daily_claimed_at / streak_days added below via migration for existing DBs.

  CREATE TABLE IF NOT EXISTS transactions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id     TEXT NOT NULL REFERENCES players(id),
    amount        INTEGER NOT NULL,           -- positive = credit, negative = debit
    type          TEXT NOT NULL,              -- 'claim' | 'bet' | 'payout' | 'adjust'
    game          TEXT,                       -- 'slots' | 'poker' | ... | null
    balance_after INTEGER NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Audit trail for seeded-RNG games: (seed, config_version, stake) replays
  -- the exact outcome via scripts/slots2-replay.mjs.
  CREATE TABLE IF NOT EXISTS spins (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id      TEXT NOT NULL REFERENCES players(id),
    game           TEXT NOT NULL,             -- 'slots'
    stake          INTEGER NOT NULL,
    payout         INTEGER NOT NULL,
    seed           TEXT NOT NULL,             -- hex, >= 16 bytes
    config_version TEXT NOT NULL,             -- e.g. 'medium-1'
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Migration: add the daily-bonus bookkeeping columns to existing player tables
// (CREATE TABLE IF NOT EXISTS won't add columns to a DB that predates them).
{
  const cols = db.prepare('PRAGMA table_info(players)').all().map((c) => c.name);
  if (!cols.includes('daily_claimed_at')) {
    db.exec('ALTER TABLE players ADD COLUMN daily_claimed_at TEXT');
  }
  if (!cols.includes('streak_days')) {
    db.exec('ALTER TABLE players ADD COLUMN streak_days INTEGER NOT NULL DEFAULT 0');
  }
}

const STARTING_BALANCE = 1000;

// Daily bonus: an unconditional once-per-24h top-up (distinct from the
// balance-gated low-balance claim). A consecutive-day streak adds +50/day on
// top of the 250 base, capped at +250 — so the schedule is 250, 300, 350, 400,
// 450, then 500/day from the 6th consecutive day. Missing a full day (no claim
// within 48h of the last) resets the streak to 1.
const DAILY_BASE = 250;
const DAILY_STREAK_STEP = 50;
const DAILY_STREAK_MAX_BONUS = 250;
const DAY_MS = 86_400_000;

// Pure planner: given the last claim time + current streak, what happens now?
function dailyPlan(lastClaimedAt, streakDays, now) {
  const last = lastClaimedAt ? Date.parse(lastClaimedAt) : null;
  const sinceLast = last === null ? Infinity : now - last;
  const onCooldown = sinceLast < DAY_MS;
  // Streak continues only if the previous claim was within the last 48h (no
  // full day was missed); otherwise it restarts at 1.
  const continues = last !== null && sinceLast < 2 * DAY_MS;
  const newStreak = continues ? streakDays + 1 : 1;
  const bonus = Math.min((newStreak - 1) * DAILY_STREAK_STEP, DAILY_STREAK_MAX_BONUS);
  return {
    onCooldown,
    nextAvailableAt: last === null ? null : new Date(last + DAY_MS).toISOString(),
    newStreak,
    amount: DAILY_BASE + bonus,
  };
}

export function createPlayer(name) {
  const id = randomUUID();
  db.prepare('INSERT INTO players (id, name, balance) VALUES (?, ?, ?)').run(
    id,
    name,
    STARTING_BALANCE,
  );
  db.prepare(
    'INSERT INTO transactions (player_id, amount, type, balance_after) VALUES (?, ?, ?, ?)',
  ).run(id, STARTING_BALANCE, 'claim', STARTING_BALANCE);
  return getPlayer(id);
}

export function getPlayer(id) {
  return db
    .prepare('SELECT id, name, balance, created_at FROM players WHERE id = ?')
    .get(id);
}

/**
 * Apply a balance change atomically. amount > 0 credits, amount < 0 debits.
 * Throws { code: 'INSUFFICIENT_FUNDS' } on overdraft.
 */
export function applyTransaction(playerId, amount, type, game = null) {
  amount = Math.trunc(amount);
  db.exec('BEGIN IMMEDIATE');
  try {
    const player = db
      .prepare('SELECT balance FROM players WHERE id = ?')
      .get(playerId);
    if (!player) {
      const err = new Error('Player not found');
      err.code = 'NOT_FOUND';
      throw err;
    }
    const newBalance = player.balance + amount;
    if (newBalance < 0) {
      const err = new Error('Insufficient tokens');
      err.code = 'INSUFFICIENT_FUNDS';
      throw err;
    }
    db.prepare('UPDATE players SET balance = ? WHERE id = ?').run(newBalance, playerId);
    db.prepare(
      'INSERT INTO transactions (player_id, amount, type, game, balance_after) VALUES (?, ?, ?, ?, ?)',
    ).run(playerId, amount, type, game, newBalance);
    db.exec('COMMIT');
    return newBalance;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** Record one seeded spin in the audit table. Returns the row id. */
export function recordSpin({ playerId, game, stake, payout, seed, configVersion }) {
  const { lastInsertRowid } = db
    .prepare(
      'INSERT INTO spins (player_id, game, stake, payout, seed, config_version) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(playerId, game, stake, payout, seed, configVersion);
  return lastInsertRowid;
}

/**
 * Bump a spin's audited payout (e.g. when an interactive Pick-a-Prize round
 * resolves after the base spin was already recorded). Adds `delta` to the
 * stored payout so SUM(spins.payout) keeps matching total slots ledger credits.
 */
export function addSpinPayout(spinId, delta) {
  db.prepare('UPDATE spins SET payout = payout + ? WHERE id = ?').run(Math.trunc(delta), spinId);
}

export function getTransactions(playerId, limit = 20) {
  return db
    .prepare(
      'SELECT id, amount, type, game, balance_after, created_at FROM transactions WHERE player_id = ? ORDER BY id DESC LIMIT ?',
    )
    .all(playerId, limit);
}

/** Daily-bonus status for display: is it claimable now, the next amount, streak. */
export function getDailyStatus(playerId, now = Date.now()) {
  const row = db
    .prepare('SELECT daily_claimed_at, streak_days FROM players WHERE id = ?')
    .get(playerId);
  if (!row) {
    const err = new Error('Player not found');
    err.code = 'NOT_FOUND';
    throw err;
  }
  const plan = dailyPlan(row.daily_claimed_at, row.streak_days ?? 0, now);
  return {
    available: !plan.onCooldown,
    amount: plan.amount, // what the next claim pays (preview)
    streakDays: row.streak_days ?? 0,
    nextAvailableAt: plan.onCooldown ? plan.nextAvailableAt : null,
  };
}

/**
 * Claim the daily bonus. Credits via the ledger (type 'claim', game 'daily')
 * and stamps the claim time + new streak. Throws { code: 'DAILY_COOLDOWN',
 * expose: true } with nextAvailableAt if claimed within the last 24h.
 */
export function claimDailyBonus(playerId, now = Date.now()) {
  const row = db
    .prepare('SELECT daily_claimed_at, streak_days FROM players WHERE id = ?')
    .get(playerId);
  if (!row) {
    const err = new Error('Player not found');
    err.code = 'NOT_FOUND';
    throw err;
  }
  const plan = dailyPlan(row.daily_claimed_at, row.streak_days ?? 0, now);
  if (plan.onCooldown) {
    const err = new Error('Daily bonus already claimed — check back later');
    err.code = 'DAILY_COOLDOWN';
    err.expose = true;
    err.nextAvailableAt = plan.nextAvailableAt;
    throw err;
  }
  // Credit first (atomic), then stamp. Worst case on a crash between the two is
  // one extra claim — acceptable for a friends-only app, no money at stake.
  const balance = applyTransaction(playerId, plan.amount, 'claim', 'daily');
  db.prepare('UPDATE players SET daily_claimed_at = ?, streak_days = ? WHERE id = ?').run(
    new Date(now).toISOString(),
    plan.newStreak,
    playerId,
  );
  return {
    balance,
    claimed: plan.amount,
    streakDays: plan.newStreak,
    nextAvailableAt: new Date(now + DAY_MS).toISOString(),
  };
}
