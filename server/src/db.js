import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const dataDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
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

const STARTING_BALANCE = 1000;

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
