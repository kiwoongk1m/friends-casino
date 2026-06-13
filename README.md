# Friends Casino

A fake-money social casino for friends. **Virtual tokens only — no real currency, no payments, ever.**

## Stack

- **Client**: React + Vite + react-router-dom (`client/`)
- **Server**: Node 22 + Express + Socket.IO (`server/`)
- **Database**: SQLite via the built-in `node:sqlite` (file at `server/data/casino.db`, auto-created)
- **Real-time**: Socket.IO (wallet pushes, shared crash rounds, the shared poker table)

## Run it

```sh
npm install     # once, from the repo root (npm workspaces)
npm run dev     # starts server (:3001) + client (:5173)
```

Open http://localhost:5173 — enter a name, get 1,000 tokens, play Slots, Blackjack, Texas Hold'em, Crash, or Plinko.

## Layout

```
client/   Vite React app (pages in src/pages, wallet state in src/player.jsx)
server/   Express API + Socket.IO (src/index.js), DB layer (src/db.js), game logic (src/slots2/, src/blackjack.js, src/crash.js, src/plinko.js, src/poker.js)
```

## API

- `POST /api/players` `{name}` — create player (1,000 starting tokens)
- `GET /api/players/:id` — get player + balance + `daily` bonus status (`{available, amount, streakDays, nextAvailableAt}`)
- `POST /api/players/:id/claim` — free 1,000 tokens (only when balance < 100)
- `POST /api/players/:id/daily` — daily bonus: 250 base + a consecutive-day streak (+50/day, capped at +250 → up to 500/day), claimable once per 24h regardless of balance. 400 with `nextAvailableAt` if still on cooldown
- `GET /api/players/:id/transactions` — recent ledger entries (read-only history; there is intentionally no generic write endpoint — all balance changes go through a game route or the claim/daily faucets so per-game audit invariants can't be bypassed)
- `POST /api/games/slots/spin` `{playerId, bet}` — one Midnight Vault spin (bet 20–500); the response is a versioned SpinResult (`engine: "slots2/medium-1"`) with `window`, `lineWins`, `wilds`, scatter pays, fully-resolved `freeSpins` / `holdWin` bonuses, `totalPayout`, and the new `balance`. If the **Pick-a-Prize** bonus triggers, `pick` comes back as `{pending: true, boxes}` instead — the award is deferred to an interactive session (below) and is **not** in this `totalPayout`
- `GET /api/games/slots/pick/:playerId` — current Vault Crack state for resume/reconnect: `{boxes, revealed[], picksRemaining, multiplier, runningTotal, alarmHit, finished}`. Only **opened** boxes appear in `revealed`; unopened contents are never serialised. 400 if no round is live
- `POST /api/games/slots/pick/choose` `{playerId, boxIndex}` — reveal one box (validated: live session, in-range, unopened, picks remain). On round end (alarm or picks exhausted) the pick award is credited via the ledger and the audit `spins` row is bumped so `SUM(spins.payout)` still equals total slots credits; the resolved state includes `award` and the new `balance`. A pick round left open is forfeited (banked) on the player's next spin
- `POST /api/games/plinko/drop` `{playerId, bet}` — server rolls the 12-bounce path; returns `path`, `slot`, `multiplier`, `payout`
- `POST /api/games/blackjack/deal` `{playerId, bet}` — debit the bet, deal a new hand (1–500 tokens)
- `POST /api/games/blackjack/hit` / `/stand` / `/double` `{playerId}` — play out the current hand; `/double` debits a second bet, deals exactly one card, then auto-stands
- `POST /api/games/crash/bet` `{playerId, bet, autoCashout?}` — join the current crash round (betting phase only); optional auto cash-out target > 1.00x
- `POST /api/games/crash/cashout` `{playerId}` — cash out at the server's current multiplier
- `POST /api/games/poker/sit` `{playerId, buyIn}` — take a seat at the shared table (buy-in 200–1000 debited from the wallet). If the table is full, you're added to a FIFO **waitlist** instead (`{waitlisted, position}` — no tokens taken until a seat opens and you're auto-seated)
- `POST /api/games/poker/leave` `{playerId}` — stand up; remaining stack is credited back (mid-hand: your hand is folded first; all-in: you're cashed out when the hand ends). If you're only on the waitlist, this removes you from the queue
- `POST /api/games/poker/sitout` `{playerId, sitOut}` — voluntarily sit out (`true`) or sit back in (`false`); keeps your seat and stack but skips you from the next hands
- `POST /api/games/poker/action` `{playerId, action, amount?}` — `fold` / `check` / `call` / `bet` / `raise` (amount = raise **to**, min-raise enforced) / `allin`

Socket events: `register`, `crash:subscribe`, `poker:subscribe` (client→server); `wallet:update`, `crash:state`, `crash:tick`, `poker:state`, `poker:hole` (server→client).

Crash runs a single global round loop (betting ~7s → multiplier rises ~10 ticks/sec → crash → ~3.5s intermission). Crash points use `crashPoint = (1 - edge) / (1 - r)` with crypto RNG and a 4% house edge; instant 1.00x busts happen ~4% of rounds. Auto cash-outs settle server-side at the player's target (any target strictly below the crash point pays, regardless of tick granularity). History is in-memory only.

Blackjack is heads-up vs the dealer: fresh crypto-shuffled single deck per hand, dealer stands on all 17s, blackjack pays 3:2 (floored to whole tokens), push returns the stake. You can **split a matching-rank pair** into separate hands (aces included, each played out normally; resplit up to 4 hands, double-after-split allowed); each split debits another bet and settles independently against the dealer. Hand state lives in server memory per player as a `hands[]` model with an active pointer; the dealer's hole card never appears in API responses until the round is over. The client deals the dealer out one card at a time with a hole-card flip. No insurance/surrender yet (future work).

Texas Hold'em is one global 6-max table (blinds 5/10) that deals automatically while ≥2 seated players have chips. The wallet ledger is touched only at sit-down (debit buy-in) and stand-up (credit remaining stack); winnings stay on the table in between. The engine is fully server-authoritative: crypto-shuffled deck, betting rounds with min-raise tracking, all-ins with proper side pots, a ~25s turn clock (auto-check when free, otherwise auto-fold), and showdown evaluation via the `pokersolver` package. Hole cards are sent only to their owner's private socket room (`poker:hole`); the `poker:state` broadcast never contains the deck or anyone else's hole cards, and only hands that reach showdown are revealed. Disconnects get a 10s grace, then auto-fold when action reaches them and are stood up (stack returned to wallet) at hand end. Players can voluntarily **sit out** (keep seat + stack, skip hands) and sit back in, and a **FIFO waitlist** seats extra players automatically when a spot frees up between hands (buy-in clamped to current balance, dropped if they can no longer afford the minimum or have left). Future work: multiple tables, chat, straddles, run-it-twice, rabbit hunt, hand history persistence.

Plinko is a 12-row Galton board (13 slots, binomial path from 12 crypto-RNG coin flips). Multipliers run 26x at the edges down to 0.4x in the middle; expected return ≈ 96.1% (EV math in `server/src/plinko.js`).

Slots is "Midnight Vault": 3×5 reels, 20 fixed paylines, multiplier wilds (×2/×3, stacking), scatter free spins with a rising Heat multiplier, Pick-a-Prize, and Hold & Win. The math engine (`server/src/slots2/`) is pure and seeded: every spin's `(seed, configVersion, stake)` is stored in the `spins` audit table and replays exactly via `node scripts/slots2-replay.mjs <seedHex> [stake]`. Target RTP 96.0%, Monte Carlo-gated via `scripts/slots2-rtp.mjs`; the full design is in `docs/slots-3x5-upgrade.md`.

Bonuses are interactive takeovers (stage 3). **Free Spins** and **Hold & Win** resolve server-side in the spin request (one debit, one aggregate credit) and play as skippable client animations that always end on the paid total. **Pick-a-Prize** is genuine player input: the engine builds the box layout with the same RNG draws but defers the award, the server holds a short-lived in-memory session (keyed by playerId, the `blackjack.js` pattern) in `server/src/slotsPick.js`, the player reveals boxes one at a time, and the award is credited + reconciled into the audit row at round end. The layout never leaves the server — only opened boxes are ever sent. A refresh resumes the round from the state endpoint; a second concurrent pick session is rejected.
