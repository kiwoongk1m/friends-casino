# Friends Casino

A fake-money social casino for friends. **Virtual tokens only — no real currency, no payments, ever.**

## Stack

- **Client**: React + Vite + react-router-dom (`client/`)
- **Server**: Node 22 + Express + Socket.IO (`server/`)
- **Database**: SQLite via the built-in `node:sqlite` (file at `server/data/casino.db`, auto-created)
- **Real-time**: Socket.IO (wallet pushes + heartbeat; poker tables and crash rounds later)

## Run it

```sh
npm install     # once, from the repo root (npm workspaces)
npm run dev     # starts server (:3001) + client (:5173)
```

Open http://localhost:5173 — enter a name, get 1,000 tokens, play Slots.

## Layout

```
client/   Vite React app (pages in src/pages, wallet state in src/player.jsx)
server/   Express API + Socket.IO (src/index.js), DB layer (src/db.js), game logic (src/slots.js)
```

## API

- `POST /api/players` `{name}` — create player (1,000 starting tokens)
- `GET /api/players/:id` — get player + balance
- `POST /api/players/:id/claim` — free 1,000 tokens (only when balance < 100)
- `POST /api/players/:id/transactions` `{amount, type, game}` — generic debit/credit
- `GET /api/players/:id/transactions` — recent ledger entries
- `POST /api/games/slots/spin` `{playerId, bet}` — server-side slots round

Socket events: `register` (client→server), `wallet:update`, `server:heartbeat` (server→client).
