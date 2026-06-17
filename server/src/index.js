import express from 'express';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { Server } from 'socket.io';
import cors from 'cors';
import {
  createPlayer,
  getPlayer,
  applyTransaction,
  getTransactions,
  recordSpin,
  getDailyStatus,
  claimDailyBonus,
} from './db.js';
import { playSpin, compileConfig } from './slots2/engine.js';
import { createRng } from './slots2/rng.js';
import slotsConfig from './slots2/config.medium.js';
import * as slotsPick from './slotsPick.js';
import { dropBall } from './plinko.js';
import { createCrashGame } from './crash.js';
import { createPokerTable } from './poker.js';
import * as blackjack from './blackjack.js';

// In production the host (Render/Railway/Fly) injects PORT and we honour it.
// Locally there's no PORT in the server's own env (dev tooling injects PORT for
// the Vite client, not here), so we fall back to API_PORT/3001 and never
// collide with Vite.
const PORT = process.env.PORT || process.env.API_PORT || 3001;

// When the client is served from a different origin (e.g. Vercel) cross-origin
// requests need an explicit allow-list. Set CLIENT_ORIGIN to the deployed
// client URL; unset (local dev behind the Vite proxy) stays same-origin.
// No credentials: auth is a player id in the request body, not a cookie, so we
// avoid the invalid `origin:'*' + credentials` combo browsers reject.
const ORIGIN = process.env.CLIENT_ORIGIN || '*';

const app = express();
app.use(cors({ origin: ORIGIN }));
app.use(express.json());

const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: ORIGIN } });

// ---------- real-time ----------

io.on('connection', (socket) => {
  // Client tells us who it is; we put it in a per-player room so wallet
  // updates can be pushed from anywhere on the server.
  socket.on('register', (playerId) => {
    if (typeof playerId === 'string' && playerId) {
      socket.join(`player:${playerId}`);
      const player = getPlayer(playerId);
      if (player) socket.emit('wallet:update', { balance: player.balance });
    }
  });
});

function pushWallet(playerId, balance) {
  io.to(`player:${playerId}`).emit('wallet:update', { balance });
}

// ---------- helpers ----------

function sendError(res, err) {
  if (err.code === 'NOT_FOUND') return res.status(404).json({ error: 'Player not found' });
  if (err.code === 'INSUFFICIENT_FUNDS')
    return res.status(400).json({ error: 'Not enough tokens' });
  if (err.expose) return res.status(400).json({ error: err.message }); // game-rule rejections
  console.error(err);
  return res.status(500).json({ error: 'Internal error' });
}

// ---------- player / wallet API ----------

// Attach daily-bonus status so the client can render the badge in one round-trip.
function withDaily(player) {
  return { ...player, daily: getDailyStatus(player.id) };
}

app.post('/api/players', (req, res) => {
  const name = String(req.body?.name ?? '').trim().slice(0, 30);
  if (!name) return res.status(400).json({ error: 'Name is required' });
  res.status(201).json(withDaily(createPlayer(name)));
});

app.get('/api/players/:id', (req, res) => {
  const player = getPlayer(req.params.id);
  if (!player) return res.status(404).json({ error: 'Player not found' });
  res.json(withDaily(player));
});

app.get('/api/players/:id/transactions', (req, res) => {
  const player = getPlayer(req.params.id);
  if (!player) return res.status(404).json({ error: 'Player not found' });
  res.json(getTransactions(req.params.id));
});

// Free token claim: only available when you're broke-ish, so it can't be
// used to print money mid-session.
const CLAIM_AMOUNT = 1000;
const CLAIM_THRESHOLD = 100;

// Single-player games share one bet ceiling so the max bet can't drift apart
// per game (it used to: slots 500 vs plinko/crash 1000). 500 = half a starting
// wallet, a deliberate ceiling. Slots has a higher floor because its stake is
// split across 20 paylines. Poker is a buy-in (200–1000), not a per-bet, and
// keeps its own bounds.
const MAX_BET = 500;
const SLOTS_MIN_BET = 20;

app.post('/api/players/:id/claim', (req, res) => {
  const player = getPlayer(req.params.id);
  if (!player) return res.status(404).json({ error: 'Player not found' });
  if (player.balance >= CLAIM_THRESHOLD) {
    return res.status(400).json({
      error: `Free tokens unlock when your balance drops below ${CLAIM_THRESHOLD}`,
    });
  }
  try {
    const balance = applyTransaction(player.id, CLAIM_AMOUNT, 'claim');
    pushWallet(player.id, balance);
    res.json({ balance, claimed: CLAIM_AMOUNT });
  } catch (err) {
    sendError(res, err);
  }
});

// Daily bonus: unconditional once-per-24h top-up with a consecutive-day streak
// (250 base, +50/day up to +250). Distinct from the balance-gated claim above.
app.post('/api/players/:id/daily', (req, res) => {
  const player = getPlayer(req.params.id);
  if (!player) return res.status(404).json({ error: 'Player not found' });
  try {
    const result = claimDailyBonus(req.params.id);
    pushWallet(req.params.id, result.balance);
    res.json(result);
  } catch (err) {
    if (err.code === 'DAILY_COOLDOWN') {
      return res
        .status(400)
        .json({ error: err.message, nextAvailableAt: err.nextAvailableAt });
    }
    sendError(res, err);
  }
});

// NOTE: there is deliberately no generic POST /transactions write endpoint.
// It existed as scaffolding so early game pages could stub bet/payout flows,
// but every game now has its own audited route. A generic writer is a footgun:
// it could record a game-tagged 'bet'/'payout' (e.g. game:'slots') straight to
// the ledger, bypassing that game's reconciliation invariants — the slots
// `spins` audit table (SUM(spins.payout) must equal slots payout credits) and
// poker's buy-in/cash-out sum-to-zero. All balance changes must go through a
// game route or the claim/daily faucets. The GET endpoint above stays (it's a
// read-only history feed and can't break anything).

// ---------- slots (Slots 2.0 "Midnight Vault", 3x5 / 20 lines) ----------

// One seeded spin: debit stake -> playSpin -> one aggregate credit for the
// base game + scatter + free spins + hold&win. The (seed, configVersion,
// stake) triple is stored in the `spins` audit table so any outcome replays
// via scripts/slots2-replay.mjs.
//
// Pick-a-Prize is the one deferred component: when it triggers we run the spin
// with deferPick so the engine builds the box layout (same RNG draws) but does
// NOT auto-resolve/credit the award. The audit row is recorded with the
// base-only payout; an interactive session (see slotsPick.js) credits the pick
// award and bumps that same row at round end so SUM(spins.payout) still equals
// total slots ledger credits.

const slotsCompiled = compileConfig(slotsConfig);

app.post('/api/games/slots/spin', (req, res) => {
  const { playerId } = req.body ?? {};
  const bet = Math.trunc(Number(req.body?.bet));
  if (!playerId) return res.status(400).json({ error: 'playerId is required' });
  if (!Number.isFinite(bet) || bet < SLOTS_MIN_BET || bet > MAX_BET) {
    return res.status(400).json({ error: `bet must be between ${SLOTS_MIN_BET} and ${MAX_BET}` });
  }
  try {
    // A pick round left open from a previous spin is forfeited (banked) first
    // so the ledger never drifts; only then debit the new bet.
    slotsPick.forfeitIfAny(playerId);

    // Debit the bet first — overdraft check happens here.
    let balance = applyTransaction(playerId, -bet, 'bet', 'slots');
    const seed = randomBytes(16);
    const result = playSpin(slotsConfig, createRng(seed), bet, { deferPick: true });
    const pickPending = Boolean(result.pick?.deferred);

    // totalPayout already excludes the deferred pick award — record it as the
    // base-only audited payout.
    const spinId = recordSpin({
      playerId,
      game: 'slots',
      stake: bet,
      payout: result.totalPayout,
      seed: seed.toString('hex'),
      configVersion: slotsConfig.configVersion,
    });
    if (result.totalPayout > 0) {
      balance = applyTransaction(playerId, result.totalPayout, 'payout', 'slots');
    }

    // The layout must never leave the server. Replace it with a pending flag.
    const payload = { ...result };
    if (pickPending) {
      slotsPick.startSession(playerId, {
        compiled: slotsCompiled,
        layout: result.pick.layout,
        stake: bet,
        spinId,
      });
      payload.pick = { pending: true, boxes: slotsCompiled.pick.boxes };
    }

    pushWallet(playerId, balance);
    res.json({ engine: `slots2/${slotsConfig.configVersion}`, ...payload, bet, balance });
  } catch (err) {
    sendError(res, err);
  }
});

// Interactive Pick-a-Prize: GET state (resume), POST a box choice. The server
// reveals; the client only ever sends a box index. Unopened box contents are
// never serialised.
app.get('/api/games/slots/pick/:playerId', (req, res) => {
  try {
    res.json(slotsPick.getState(req.params.playerId));
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/games/slots/pick/state', (req, res) => {
  const { playerId } = req.body ?? {};
  if (!playerId) return res.status(400).json({ error: 'playerId is required' });
  try {
    res.json(slotsPick.getState(playerId));
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/games/slots/pick/choose', (req, res) => {
  const { playerId } = req.body ?? {};
  const boxIndex = Math.trunc(Number(req.body?.boxIndex));
  if (!playerId) return res.status(400).json({ error: 'playerId is required' });
  if (!Number.isInteger(boxIndex)) {
    return res.status(400).json({ error: 'boxIndex is required' });
  }
  try {
    const state = slotsPick.choose(playerId, boxIndex);
    if (state.balance !== undefined) pushWallet(playerId, state.balance);
    res.json(state);
  } catch (err) {
    sendError(res, err);
  }
});

// ---------- plinko ----------

app.post('/api/games/plinko/drop', (req, res) => {
  const { playerId } = req.body ?? {};
  const bet = Math.trunc(Number(req.body?.bet));
  if (!playerId) return res.status(400).json({ error: 'playerId is required' });
  if (!Number.isFinite(bet) || bet < 1 || bet > MAX_BET) {
    return res.status(400).json({ error: `bet must be between 1 and ${MAX_BET}` });
  }
  try {
    // Debit the bet first — overdraft check happens here.
    let balance = applyTransaction(playerId, -bet, 'bet', 'plinko');
    const result = dropBall(bet);
    if (result.payout > 0) {
      balance = applyTransaction(playerId, result.payout, 'payout', 'plinko');
    }
    pushWallet(playerId, balance);
    res.json({ ...result, bet, balance });
  } catch (err) {
    sendError(res, err);
  }
});

// ---------- blackjack ----------

// Stateful per-player hand: deal debits, hit/stand/double mutate the same
// server-side session, payout credits at hand end. The dealer's hole card is
// never present in responses until the hand is over.

// Resume endpoint: a client that reloaded mid-hand fetches this on mount to
// rehydrate the live session the server still holds.
app.get('/api/games/blackjack/state/:playerId', (req, res) => {
  res.json(blackjack.getState(req.params.playerId));
});

app.post('/api/games/blackjack/deal', (req, res) => {
  const { playerId } = req.body ?? {};
  const bet = Math.trunc(Number(req.body?.bet));
  if (!playerId) return res.status(400).json({ error: 'playerId is required' });
  if (!Number.isFinite(bet) || bet < 1 || bet > MAX_BET) {
    return res.status(400).json({ error: `bet must be between 1 and ${MAX_BET}` });
  }
  try {
    const state = blackjack.deal(playerId, bet);
    pushWallet(playerId, state.balance);
    res.json(state);
  } catch (err) {
    sendError(res, err);
  }
});

for (const action of ['hit', 'stand', 'double', 'split']) {
  app.post(`/api/games/blackjack/${action}`, (req, res) => {
    const { playerId } = req.body ?? {};
    if (!playerId) return res.status(400).json({ error: 'playerId is required' });
    try {
      const state = blackjack[action](playerId);
      pushWallet(playerId, state.balance);
      res.json(state);
    } catch (err) {
      sendError(res, err);
    }
  });
}

// ---------- crash ----------

// Single global round loop shared by everyone; starts cycling immediately.
const crashGame = createCrashGame(io, pushWallet);

app.post('/api/games/crash/bet', (req, res) => {
  const { playerId, autoCashout } = req.body ?? {};
  const bet = Math.trunc(Number(req.body?.bet));
  if (!playerId) return res.status(400).json({ error: 'playerId is required' });
  if (!Number.isFinite(bet) || bet < 1 || bet > MAX_BET) {
    return res.status(400).json({ error: `bet must be between 1 and ${MAX_BET}` });
  }
  // Optional auto cash-out target: must be > 1.00x; stored to 2 decimals.
  let auto = null;
  if (autoCashout !== undefined && autoCashout !== null && autoCashout !== '') {
    auto = Math.round(Number(autoCashout) * 100) / 100;
    if (!Number.isFinite(auto) || auto <= 1 || auto > 1000) {
      return res
        .status(400)
        .json({ error: 'auto cash out must be greater than 1.00' });
    }
  }
  try {
    res.json(crashGame.placeBet(playerId, bet, auto));
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/games/crash/cashout', (req, res) => {
  const { playerId } = req.body ?? {};
  if (!playerId) return res.status(400).json({ error: 'playerId is required' });
  try {
    res.json(crashGame.cashOut(playerId));
  } catch (err) {
    sendError(res, err);
  }
});

// ---------- poker ----------

// Single global 6-max table; hands deal automatically while ≥2 players have
// chips. Wallet is touched only at sit (debit buy-in) / stand-up (credit stack).
const poker = createPokerTable(io, pushWallet);

app.post('/api/games/poker/sit', (req, res) => {
  const { playerId } = req.body ?? {};
  const buyIn = Math.trunc(Number(req.body?.buyIn));
  if (!playerId) return res.status(400).json({ error: 'playerId is required' });
  if (!Number.isFinite(buyIn) || buyIn < 200 || buyIn > 1000) {
    return res.status(400).json({ error: 'buy-in must be between 200 and 1000' });
  }
  try {
    res.json(poker.sit(playerId, buyIn));
  } catch (err) {
    sendError(res, err);
  }
});

app.post('/api/games/poker/leave', (req, res) => {
  const { playerId } = req.body ?? {};
  if (!playerId) return res.status(400).json({ error: 'playerId is required' });
  try {
    res.json(poker.leave(playerId));
  } catch (err) {
    sendError(res, err);
  }
});

// Voluntary sit-out toggle: keep your seat + stack but skip hands.
app.post('/api/games/poker/sitout', (req, res) => {
  const { playerId, sitOut } = req.body ?? {};
  if (!playerId) return res.status(400).json({ error: 'playerId is required' });
  try {
    res.json(poker.setSitOut(playerId, sitOut === true));
  } catch (err) {
    sendError(res, err);
  }
});

const POKER_ACTIONS = ['fold', 'check', 'call', 'bet', 'raise', 'allin'];

app.post('/api/games/poker/action', (req, res) => {
  const { playerId, action, amount } = req.body ?? {};
  if (!playerId) return res.status(400).json({ error: 'playerId is required' });
  if (!POKER_ACTIONS.includes(action)) {
    return res.status(400).json({ error: `action must be one of ${POKER_ACTIONS.join(', ')}` });
  }
  try {
    res.json(poker.act(playerId, action, amount) ?? { ok: true });
  } catch (err) {
    sendError(res, err);
  }
});

httpServer.listen(PORT, () => {
  console.log(`casino server listening on http://localhost:${PORT}`);
});
