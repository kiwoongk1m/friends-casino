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
server/   Express API + Socket.IO (src/index.js), DB layer (src/db.js), game logic (src/slots.js, src/blackjack.js, src/crash.js, src/plinko.js, src/poker.js)
```

## API

- `POST /api/players` `{name}` — create player (1,000 starting tokens)
- `GET /api/players/:id` — get player + balance
- `POST /api/players/:id/claim` — free 1,000 tokens (only when balance < 100)
- `POST /api/players/:id/transactions` `{amount, type, game}` — generic debit/credit
- `GET /api/players/:id/transactions` — recent ledger entries
- `POST /api/games/slots/spin` `{playerId, bet}` — server-side slots round
- `POST /api/games/plinko/drop` `{playerId, bet}` — server rolls the 12-bounce path; returns `path`, `slot`, `multiplier`, `payout`
- `POST /api/games/blackjack/deal` `{playerId, bet}` — debit the bet, deal a new hand (1–500 tokens)
- `POST /api/games/blackjack/hit` / `/stand` / `/double` `{playerId}` — play out the current hand; `/double` debits a second bet, deals exactly one card, then auto-stands
- `POST /api/games/crash/bet` `{playerId, bet, autoCashout?}` — join the current crash round (betting phase only); optional auto cash-out target > 1.00x
- `POST /api/games/crash/cashout` `{playerId}` — cash out at the server's current multiplier
- `POST /api/games/poker/sit` `{playerId, buyIn}` — take a seat at the shared table (buy-in 200–1000 debited from the wallet)
- `POST /api/games/poker/leave` `{playerId}` — stand up; remaining stack is credited back (mid-hand: your hand is folded first; all-in: you're cashed out when the hand ends)
- `POST /api/games/poker/action` `{playerId, action, amount?}` — `fold` / `check` / `call` / `bet` / `raise` (amount = raise **to**, min-raise enforced) / `allin`

Socket events: `register`, `crash:subscribe`, `poker:subscribe` (client→server); `wallet:update`, `crash:state`, `crash:tick`, `poker:state`, `poker:hole` (server→client).

Crash runs a single global round loop (betting ~7s → multiplier rises ~10 ticks/sec → crash → ~3.5s intermission). Crash points use `crashPoint = (1 - edge) / (1 - r)` with crypto RNG and a 4% house edge; instant 1.00x busts happen ~4% of rounds. Auto cash-outs settle server-side at the player's target (any target strictly below the crash point pays, regardless of tick granularity). History is in-memory only.

Blackjack is heads-up vs the dealer: fresh crypto-shuffled single deck per hand, dealer stands on all 17s, blackjack pays 3:2 (floored to whole tokens), push returns the stake. Hand state lives in server memory per player; the dealer's hole card never appears in API responses until the hand is over. No splits/insurance/surrender yet (future work).

Texas Hold'em is one global 6-max table (blinds 5/10) that deals automatically while ≥2 seated players have chips. The wallet ledger is touched only at sit-down (debit buy-in) and stand-up (credit remaining stack); winnings stay on the table in between. The engine is fully server-authoritative: crypto-shuffled deck, betting rounds with min-raise tracking, all-ins with proper side pots, a ~25s turn clock (auto-check when free, otherwise auto-fold), and showdown evaluation via the `pokersolver` package. Hole cards are sent only to their owner's private socket room (`poker:hole`); the `poker:state` broadcast never contains the deck or anyone else's hole cards, and only hands that reach showdown are revealed. Disconnects get a 10s grace, then auto-fold when action reaches them and are stood up (stack returned to wallet) at hand end. Future work: multiple tables, chat, straddles, run-it-twice, rabbit hunt, hand history persistence.

Plinko is a 12-row Galton board (13 slots, binomial path from 12 crypto-RNG coin flips). Multipliers run 26x at the edges down to 0.4x in the middle; expected return ≈ 96.1% (EV math in `server/src/plinko.js`).

Slots 2.0 ("Midnight Vault", 3×5/20-line) is in progress: the design lives in `docs/slots-3x5-upgrade.md`, and the stage-1 math engine (pure, seeded, Monte Carlo-gated via `scripts/slots2-rtp.mjs`) lives in `server/src/slots2/` — no player-facing change yet.
