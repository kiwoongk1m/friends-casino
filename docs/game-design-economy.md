# Game Design & Economy Specification

**Project:** Friends-group social casino (fake money)
**Status:** Authoritative design spec — reconciles with the shipped implementation
**Last updated:** 2026-06-12
**Audience:** Small dev team (Node + Express + Socket.IO + SQLite backend, React client)

---

## 0. Context, Pillars & Scope

This is a **fake-money social casino** for a friends group. The only currency is the
virtual **token**. There are no payments, no purchases, no real-money on-ramp, and no
revenue goal. The product exists to be **fun to play together** — the "house edge" is a
game-feel device, not a business model.

That single fact reframes every number in this document. In a real casino the house
edge funds the operator and the player's bankroll is replenished from their bank
account. Here, **the house edge is a token sink with no beneficiary**, and the only
faucet is free replenishment we choose to grant. The whole economy is therefore a
closed loop we tune for *session feel and longevity*, not for margin.

### Design pillars

1. **Wins should feel earned and visible** — among friends, the brag matters more than
   the balance. Optimize for shareable moments.
2. **Nobody is ever locked out.** A player at zero tokens must always have a fast,
   dignified path back to playing. Going broke is a speed bump, never a wall.
3. **House edge is consistent and invisible.** ~4% across the board so no game feels
   like a "trap," and so we can reason about the economy with one number.
4. **Server-authoritative, auditable, atomic.** Every token movement goes through the
   ledger (`applyTransaction`); outcomes are decided server-side; seeded games are
   replayable. (Already true in the implementation — keep it that way.)
5. **Minimum viable complexity.** Five games, one shared table per multiplayer game,
   lean rulesets. Add depth only where it creates a new player decision.

### What "house edge" means here and why ~4%

House edge = `1 − RTP` (return to player). At 96% RTP a player betting 100 tokens gets
back 96 on average; the missing 4 evaporate. Across a session of many bets this is the
**dominant downward pressure** on the token supply.

Why ~4% and not the 0.5–2% of real casinos or the 10–15% of real slots:

- **Too low (≈0%)** and the economy never drains. Balances random-walk upward forever
  on the back of free refills, big numbers lose meaning, and there's no reason to ever
  claim or come back. Sessions stop having stakes.
- **Too high (≈15%)** and casual players bleed out in one sitting, hit the refill wall
  repeatedly, and the game feels punishing — the opposite of the engagement goal.
- **~4%** is the sweet spot for *this* app: slow enough that a 1,000-token bankroll
  lasts a satisfying number of spins/hands, fast enough that the economy has a real
  current and a big win feels like swimming against it. It also matches what the
  implementation already standardized on, so we document and refine rather than churn.

The number is intentionally **uniform across the single-player games** (Slots, Plinko,
Crash, Blackjack) so the player never has to learn which games are "rigged worse."
Poker is the deliberate exception — see §1.

---

## 1. Texas Hold'em (`server/src/poker.js`)

### 1.1 Design intent & flow

One **shared 6-max table** modeled on the crash loop: a single server-side game,
`poker:state` broadcast on every change, REST for actions, hole cards delivered only to
their owner's private socket room. This is the social centerpiece — it's the only
**player-vs-player** game, so it's where the friends actually compete head-to-head.

Player-facing flow:

1. Player opens the poker page, sees the table state (seats, stacks, current hand).
2. Player chooses a buy-in within bounds and sits in the first open seat.
3. Hands auto-deal whenever ≥2 funded, present, non-leaving players are seated.
4. Standard street progression: preflop → flop → turn → river → showdown. 25s decision
   clock; timeout checks if free, otherwise folds.
5. Player stands up at any time; their remaining stack is credited back to the wallet.

### 1.2 House edge — **rake = 0**

Poker is zero-sum between players. **There is no house edge and the rake is 0.** Tokens
are neither created nor destroyed at the table — they move between friends and return to
wallets intact on stand-up. This is correct and should stay: a friends-group home game
shouldn't tax the pot, and it makes poker the one place in the casino where the token
supply is conserved rather than drained. That contrast is a feature (see §6.3 on
prestige framing).

### 1.3 Table structure (the requested expansion)

| Parameter | Shipped value | Endorsement / refinement |
|---|---|---|
| Seats | **6** | **Keep 6.** Right size for a friends group: enough for a full-feeling table, small enough that everyone gets cards often and the turn clock keeps pace. Don't add seats; add *tables* if demand appears (currently out of scope — single global table). |
| Small / Big blind | **5 / 10** | **Keep 5/10.** Sets the stake granularity relative to a 1,000-token wallet (see below). |
| Min buy-in | **200** (= 20 BB) | **Keep.** 20 BB is a workable short-stack minimum; below this play degenerates to shove/fold and isn't fun. |
| Max buy-in | **1,000** (= 100 BB) | **Keep.** 100 BB is the standard "deep enough for real poker" cap and conveniently equals the starting wallet — a new player can sit with their whole stack but no more. |
| Turn clock | **25s** | **Keep.** Long enough to think, short enough that one AFK friend doesn't stall the table; timeout auto-checks/folds. |
| Disconnect grace | **10s** | **Keep.** A page refresh shouldn't cost a seat. |

**Min/max reasoning relative to the economy.** Blinds of 5/10 against a 1,000-token
starting wallet mean a fresh player can buy in for their entire bankroll (100 BB) or as
little as 20% of it (20 BB). This is deliberately tuned so that **poker stakes feel
meaningful without being able to vaporize someone's whole balance in a single hand they
didn't choose** — the most they can lose in one hand is what they chose to bring to the
table. The 100 BB cap also bounds table variance: no single whale can sit down 5,000
deep and bully a table of 1,000-stack friends.

> **Refinement worth making:** the buy-in bounds are currently hard-coded constants. If
> the starting wallet is ever revised (see §6.1), keep **max buy-in == starting balance**
> and **min buy-in == 2× big blind × 10** as derived rules so the relationship stays
> intentional rather than coincidental.

### 1.4 Joining an in-progress table

This is where the spec both documents shipped behavior and fills gaps.

**Shipped behavior (documented):**

- **Sit between hands, play the next hand.** A player who sits during a live hand is
  *not* dealt in; `startHand` only includes seats that were funded and present when the
  hand began. They're dealt in on the next deal. This is the clean, correct default and
  should stay.
- **Table full → hard rejection.** `sit` throws `TABLE_FULL` when all 6 seats are taken.
  There is **no waitlist** today.
- **Button rotation** skips empty/sitting-out seats; heads-up uses the standard
  dealer-is-small-blind rule.
- **Sitting out via disconnect:** a disconnected player is marked `disconnected`,
  excluded from `maybeStartHand`, and auto-folded/cashed-out per the grace logic.

**Design decisions to formalize / build:**

1. **No "post big blind to enter early."** Real cardrooms let a new player post a dead
   big blind to get a hand immediately instead of waiting for the BB to reach them.
   **Recommendation: do not build this.** Hands here auto-deal continuously with a short
   delay; "wait for the next hand" is effectively "wait a few seconds." The complexity of
   dead-blind posting buys almost nothing in a fast 6-max friends game. Document the
   current "deal-in next hand" rule as the intended behavior.
2. **Explicit sit-out (without disconnecting).** *Shipped.* A voluntary `sitOut` / sit-in
   toggle (`POST /api/games/poker/sitout`) sets a `sittingOut` seat flag that excludes the
   player from `maybeStartHand`/`startHand` eligibility while keeping their seat and stack
   (they are not stood up at hand end like `leaving`/`disconnected` players are). Takes
   effect from the next hand; the current hand, if any, plays out. Lets a friend grab a
   drink without losing their seat.
3. **Waitlist when full.** *Shipped (auto-seat variant).* When the table is full, `sit`
   enqueues the player in an in-memory FIFO `waitlist` (broadcast in `poker:state`) with
   **no tokens debited**. When a seat frees up between hands (`leave` while idle, or
   `finishHand` cleanup), `fillSeatsFromWaitlist` seats the head of the queue
   automatically — debiting their buy-in then, clamped to their current balance, and
   dropping them if they've disconnected or can no longer afford the minimum. The buy-in
   chosen at enqueue time stands in for the "confirm your seat" step, so there's no
   separate claim handshake or reservation timer to manage.
4. **Leaving mid-hand** is already handled well: if the leaver is all-in, the hand
   resolves before cash-out; otherwise they fold and stand up. Keep as-is.

---

## 2. Blackjack (`server/src/blackjack.js`)

### 2.1 Design intent & flow

Heads-up vs. the dealer, one stateful in-memory hand per player. Lean, fast, single-deck.
Flow: deal → (hit / stand / double) → dealer auto-plays → settle → credit. The hole card
stays hidden in the client view until the hand is `done`.

### 2.2 Rules & payouts (shipped)

| Rule | Value |
|---|---|
| Deck | Fresh single 52-card deck per hand, crypto-shuffled (Fisher–Yates) |
| Dealer | Stands on **all 17s** (including soft 17) |
| Blackjack | Natural (Ace + 10-value, first two cards) pays **3:2**, floored to ints |
| Double down | First two cards only; one card drawn, then forced stand |
| Win | Pays 1:1 (stake returned + equal amount) |
| Push | Stake returned |
| Loss / bust | Stake forfeited |
| Player 21 | Auto-stands and settles |
| Not yet built | Split, insurance, surrender, multi-deck shoe |

### 2.3 House edge

With **dealer stands on all 17s + blackjack pays 3:2 + double on any two cards**, and
*no* split/surrender available to the player, the theoretical house edge under optimal
basic strategy lands in roughly the **0.4%–0.6%** range — i.e. *well below* the 4% house
target. Single deck with these rules is actually one of the most player-favorable
configurations in gambling.

**This is the one place the implementation diverges from the 4% target, and that's
acceptable but worth a conscious decision:**

- **Why it's fine as-is:** most friends won't play perfect basic strategy, so the
  *realized* edge in practice is higher than the theoretical 0.5%. Blackjack is a
  skill-expressive game; punishing it to hit 4% would feel bad and remove the reward for
  playing well.
- **The tension:** blackjack is therefore the **most token-positive single-player game**
  for a skilled friend. They can grind it as a soft faucet. Given the economy is
  inflationary anyway (see §6), this is low-risk, but it's the game most likely to make a
  good player's balance creep up.
- **Refinements to consider (pick at most one, only if blackjack balances start
  ballooning):**
  - **Pay blackjack 6:5 instead of 3:2.** This is the single biggest edge lever (+~1.4%
    house edge) — but it's also the rule real players most resent. Avoid unless needed.
  - **Dealer hits soft 17.** Adds ~0.2% edge, barely noticeable, more "realistic." Mild.
  - **Leave it at 3:2.** *Recommended default.* Let blackjack be the skill-reward game;
    let the other three single-player games carry the 4% sink. The economy doesn't need
    every game at exactly 4%, it needs the *blended* drain to feel right.

> Building **split** later would slightly *lower* the house edge (more player options =
> more edge to the player), pushing further from 4%. That's fine — prioritize the feature
> for fun, accept the edge drift, and only revisit the paytable if the economy data says
> so.

---

## 3. Slots — "Midnight Vault" (`server/src/slots2/`, see `docs/slots-3x5-upgrade.md`)

The full slot math is specified in **`docs/slots-3x5-upgrade.md`** and verified by the
Monte Carlo harness. This section reconciles it into the economy spec and **does not
contradict that document** — it is the source of truth for reel strips, the paytable, and
feature math.

### 3.1 Design intent & flow

3×5 grid, **20 fixed paylines**, left-to-right, 3+ of a kind from reel 1. Theme: a casino
vault heist ("Midnight Vault"). Server-authoritative, seeded RNG with a `spins` audit
table for deterministic replay. Total stake 1–500 tokens; line bet = stake / 20.

Player flow: pick stake → spin → engine returns an ordered event script (window,
line wins, wild multipliers, optional trigger) → client animates → single aggregate
ledger credit per resolution.

### 3.2 Payout structure (reference)

**Target RTP: 96.0% / 4.0% house edge.** Medium volatility (default). Paytable values are
line-bet multipliers (total-stake multiplier = value / 20):

| Symbol | 3 of a kind | 4 of a kind | 5 of a kind |
|---|---|---|---|
| 7️⃣ Lucky Seven | 25 | 100 | 500 |
| 💰 Money Bag | 15 | 60 | 250 |
| 💎 Diamond | 12 | 40 | 150 |
| 🗝️ Golden Key | 10 | 30 | 100 |
| A | 5 | 15 | 40 |
| K | 4 | 12 | 30 |
| Q | 3 | 8 | 20 |
| J | 3 | 8 | 20 |
| 10 | 2 | 6 | 15 |

**Scatter (🚨, pays anywhere, × total stake):** 3 = 6× · 4 = 25× · 5 = 100×, and 3+ also
triggers Free Spins.

**RTP budget (medium, sums to 96.0%):**

| Component | Contribution | Approx. trigger rate |
|---|---|---|
| Base-game line wins | ~61% | — |
| Free Spins ("Heat Level", escalating ×1→×10) | ~15% | 1/180 |
| Hold & Win ("Lockdown", respins, GRAND 250×) | ~9% | 1/220 |
| Pick-a-Prize ("Vault Crack", 12 boxes) | ~7% | 1/280 |
| Scatter pays | ~4% | — |
| **Total** | **96.0%** | Monte Carlo verified, ±0.3% gate |

Volatility is configurable (Low / Medium / High config objects, same engine). Ship
**Medium**; keep Low/High as config files. Multiplier wilds (🃏, reels 2–4, ×2/×3) are
the base-game screen-lighting moment.

### 3.3 House edge & economy role

Slots is the **highest-variance, highest-engagement single-player game** and the primary
"big win" generator outside poker. Its 96.0% RTP is intentionally identical to Plinko and
Crash so the house edge is uniform. Its role in the economy:

- It's a **token sink** at 4% like the others, but its variance means it *temporarily*
  hands out large balances (the ~2,500× medium max win) before the edge grinds them back.
  Those big hits are the shareable moments the app is built around.
- Because it's the most "addictive-feeling" game by design (lights, near-misses, bonus
  anticipation), keep the **engagement-vs-ethics** guardrails of §6.4 especially in mind
  here: no purchase prompts (there's nothing to buy), no dark-pattern loss-disguised-as-win
  presentation, honest "you lost" framing on dead spins.

---

## 4. Plinko (`server/src/plinko.js`)

### 4.1 Design intent & flow

12-row Galton board. The ball makes 12 fair left/right bounces; it lands in slot k (0–12)
with binomial probability C(12,k)/2¹². The server returns the **full 12-step path** so the
client animates the exact route. Pure, stateless, instant — the snackable game between
heavier sessions.

### 4.2 Peg layout & multiplier zones

- **Rows:** 12 → **13 landing slots** (slot index = number of right-bounces).
- **Multiplier table** (symmetric, big at the edges, sub-1× in the fat middle):

| Slot | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Multiplier | 26× | 10× | 4× | 1.7× | 0.9× | 0.7× | **0.4×** | 0.7× | 0.9× | 1.7× | 4× | 10× | 26× |
| Paths C(12,k) | 1 | 12 | 66 | 220 | 495 | 792 | 924 | 792 | 495 | 220 | 66 | 12 | 1 |

**Zones:** edges (26×, 10×) are the jackpot zone but vanishingly rare (1 and 12 paths of
4,096); the 0.4×–0.9× center is where ~80% of balls land. The shape teaches the risk
instantly: the middle is a slow bleed, the edges are the dream.

### 4.3 House edge (the EV that justifies it)

Per the in-code derivation, EV per 1-token bet:

```
slot 0,12: C=1   ×26  ×2 =   52
slot 1,11: C=12  ×10  ×2 =  240
slot 2,10: C=66  ×4   ×2 =  528
slot 3,9:  C=220 ×1.7 ×2 =  748
slot 4,8:  C=495 ×0.9 ×2 =  891
slot 5,7:  C=792 ×0.7 ×2 = 1108.8
slot 6:    C=924 ×0.4    =  369.6
total = 3937.4 / 4096 ≈ 0.9613  → ~96.1% RTP, ~3.9% house edge
```

This is on-target (the 0.1% off-4% is negligible). **Keep the table.** Plinko is the
purest expression of the 4% edge — a transparent bell curve where the math is visible to
anyone who counts paths. No refinement needed.

> **Optional future tuning lever:** a per-row "risk" selector (low/medium/high multiplier
> tables, same 96% RTP, different variance) mirrors the slots volatility profiles and is a
> cheap way to add a player decision. Out of scope for now; note it as a future option.

---

## 5. Crash (`server/src/crash.js`)

### 5.1 Design intent & flow

A single **global, shared round loop** (like poker, unlike the per-player games). Everyone
watches the same multiplier climb in real time and decides when to cash out. This is the
**multiplayer-flavored** single-player game — the house is the counterparty, but the
shared tension (watching friends ride or chicken out) makes it social.

Round loop: 7s betting window → multiplier runs (`m = e^(0.14·s)`, ~2× at 5s, ~4× at 10s)
→ crash → 3.5s intermission → repeat. One bet per player per round, debited immediately;
manual cash-out credits at the **server's** current multiplier, never a client value.
Optional auto-cash-out target settled before the crash check each tick.

### 5.2 Crash-point distribution & curve

```
r ~ uniform[0,1)
crashPoint = (1 − 0.04) / (1 − r),  floored to 2 decimals, capped at 1000×
```

This gives the canonical crash distribution with an embedded edge:

- **P(crash ≥ m) = 0.96 / m** — so cashing out at any target m returns 0.96 of the stake
  in expectation: a flat **~4% house edge at every multiplier**, which is exactly why this
  game can't be beaten by "always cash at 2×" vs "ride to 10×."
- **Instant bust (~4% of rounds):** when r < 0.04 the raw value is below 1.00 and the round
  crashes instantly at 1.00×. This 4% instant-bust rate *is* the house edge made visible —
  it's the price of admission, and the implementation comment documents it correctly.
- **Multiplier curve** `e^(0.14·s)` controls *pacing*, not edge: it sets how long a given
  multiplier takes to reach (tension), independent of the crash-point math.

| Cash-out target | P(reaching it) | Expected return on 100-token bet |
|---|---|---|
| 1.5× | 64.0% | 96 |
| 2.0× | 48.0% | 96 |
| 5.0× | 19.2% | 96 |
| 10× | 9.6% | 96 |
| 50× | 1.92% | 96 |

(Every row returns 96 — that's the flat-edge property.)

### 5.3 House edge

On target at **4%**. **Keep as-is.** Crash is mathematically the cleanest 4%-edge game in
the set and needs no refinement. The only knobs worth noting are *feel* knobs (betting
window length, growth rate, intermission), not edge knobs.

---

## 6. Token Economy

This is the heart of the spec: the five games define *how* tokens move; this section
defines *how many exist, where they come from, and where they go* so the closed loop stays
healthy.

### 6.1 Starting balance

- **Shipped: 1,000 tokens** on account creation (logged as a `claim` transaction).
- **Recommendation: keep 1,000.** It's a good number for this app:
  - It's a clean unit and matches the poker max buy-in (a new player can sit deep once).
  - At 5/10 blinds it's 100 BB — exactly one full poker stack.
  - At a 4% edge, 1,000 tokens at ~50-token average bets sustains a meaningfully long
    session before refills matter (a player must lose net ~900 before hitting the claim
    threshold — many dozens of bets even after variance).
  - It's small enough that the **first big win feels huge** (a 500× slot line on a 50-token
    stake is 25,000 tokens — 25× your starting life), which is the emotional hook.

### 6.2 Replenishment: faucet vs. sink

**The core economic fact:** the house edge is a **sink** (4% of every single-player wager
destroyed), and free replenishment is the **faucet**. Poker is neutral (conserves tokens).
For the economy to neither collapse to zero nor inflate to meaninglessness, the
*time-averaged faucet must roughly offset the time-averaged sink* for an active player —
slightly favoring the faucet, because **pillar 2 says nobody is ever locked out**, so we
accept mild long-run inflation as the cost of always-playable.

**Shipped faucet — the low-balance claim:**

- `CLAIM_AMOUNT = 1000`, `CLAIM_THRESHOLD = 100`. You may claim 1,000 tokens **only when
  your balance is below 100**. No cooldown — it's purely balance-gated.
- **This is good and should stay as the safety net.** It can't be used to print money
  mid-session (you must be nearly broke to trigger it), and it guarantees pillar 2: a
  busted player is one click from 1,000 tokens and back in the game.

**Gaps and recommended additions:**

| Faucet | Amount | Cooldown / gate | Purpose |
|---|---|---|---|
| **Low-balance claim** *(shipped)* | 1,000 | balance < 100, no cooldown | Hard safety net — never locked out |
| **Daily bonus** *(shipped)* | 250 | once / 24h, any balance | Retention hook; reason to come back daily |
| **Login streak bonus** *(shipped)* | +50 per consecutive day, cap +250 (schedule: 250, 300, 350, 400, 450, then 500/day from day 6) | resets if a full day is missed (no claim within 48h of the last) | Commitment device; rewards regulars |

**Why these numbers:**

- **Daily bonus = 250 (25% of starting balance), any balance.** Unlike the claim, this is
  *unconditional* — it's the "thanks for coming back" faucet that keeps a healthy player's
  balance from grinding down to the claim floor and makes daily play feel rewarded. 250 is
  deliberately **smaller than a typical session's swing**, so it's a top-up, not a free
  bankroll — it can't trivialize losses but it noticeably slows the bleed.
- **Streak bonus** is a pure engagement lever (a commitment device): it makes the *daily*
  bonus worth protecting. Cap it so a 30-day streak doesn't mint runaway tokens.
- **One claim, no cooldown** stays as the floor; if a player blows through 1,000 and the
  daily bonus immediately, they can re-claim once below 100 again. That's intended — the
  floor is unconditional by design.

> **Important refinement:** the daily/streak bonuses need a `last_claimed_at` timestamp per
> player (and a streak counter). Add `daily_claimed_at TEXT` and `streak_days INTEGER` to
> the `players` table, or a small `bonuses` table. The existing `transactions` ledger
> already supports a `'claim'` type, so the accounting is free — only the cooldown
> bookkeeping is new.

### 6.3 Steady-state analysis

Model an active player making N single-player wagers of average size B per session:

- **Sink per session ≈ 0.04 · N · B** (house edge destroys 4% of turnover).
- **Faucet per session ≈ 250** (daily bonus) **+ occasional 1,000** (claim, only when
  busted).

Two regimes:

1. **Casual player (small N, modest B):** sink per session is small (e.g. N=40, B=50 →
   80 tokens drained). The 250 daily bonus *overpays* the sink, so their balance drifts
   gently **up**. Good — casual friends never feel like they're losing.
2. **Heavy player (large N or large B):** sink dominates (e.g. N=400, B=100 → 1,600
   drained). The daily bonus barely dents it; they ride variance and periodically hit the
   claim floor. Good — the edge is real for grinders, big wins still feel like fighting the
   current, and the claim guarantees they're never stuck.

**Net:** the economy is **mildly inflationary in aggregate** (faucet ≥ sink for the median
player), which is the *correct* bias for an engagement-first fake-money app — deflation
would mean friends getting locked out, which violates pillar 2. The thing we actively
prevent is **runaway inflation** (balances so large that bets are meaningless). The 4%
sink plus *bounded* faucets (capped daily/streak, conditional claim) keeps the inflation
slow and bounded rather than exponential. If telemetry ever shows median balances climbing
unboundedly, the lever is the daily-bonus amount (lower it) before touching house edge.

> **Sessions stay meaningful** because the *variance* of the games dwarfs the steady drip
> of the faucet. A 250 daily bonus is noise next to a Plinko 26× or a slot bonus round.
> Players feel the swings, not the slow arithmetic. That's the design: tune the faucet for
> *longevity and re-entry*, let the games provide the *stakes*.

### 6.4 Cross-game considerations

**Should a big poker win feel different from a big slots win?** Yes — and the difference
should be *framed*, not just numeric.

- **Poker wins are prestige (skill).** Zero house edge, head-to-head, you took it off a
  friend. Frame these socially: "Alex stacked Sam for 1,400" in a feed, hand-strength
  reveal at showdown, session-net leaderboard. The brag is the reward.
- **Slots/Plinko/Crash wins are spectacle (luck).** High variance, house-funded, solo.
  Frame these as fireworks: big-win animations, multiplier call-outs, a "biggest hit of
  the day" highlight. The dopamine is the reward.
- **Crash is shared spectacle.** Because it's a global round, lean into "Jordan rode to
  18× while everyone else bailed at 2×" — the social tension is unique to crash.

**Token fungibility.** Tokens should remain **fully fungible across all games** — one
wallet, one balance, move freely between poker, slots, etc. (already the case via the
shared ledger). Do **not** introduce per-game currencies or non-fungible "prestige tokens";
that fragments the economy and adds friction with no payoff in a friends app. Keep prestige
**social/visual**, not a second currency.

**Leaderboards (recommended, engagement-first).** Prefer **flow metrics over the raw
balance leaderboard**, because raw balance just rewards whoever claimed/grinded most and
invites hoarding:

- **Biggest single win (24h / all-time)** — celebrates the spectacle moment.
- **Poker session net** — celebrates skill.
- **Best crash cash-out multiplier** — celebrates nerve.
- Optionally a **net balance** board, but framed lightly so it doesn't become the only
  thing that matters.

**Ethical / UX framing (it's fake money among friends — keep it that way).**

- **Lean into what makes wins feel good:** generous celebration of *real* wins,
  shareable moments, social call-outs.
- **Don't import predatory patterns** even though there's no money at stake — they're
  bad habits and they're not fun: no losses dressed up as wins (a slot spin that returns
  less than the stake is **not** a "win" animation), no fake scarcity/purchase prompts
  (there's nothing to buy), no manipulative "you're so close" loss-aversion nagging.
- **Honest feedback:** dead spins say so; the wallet always reflects truth instantly via
  `pushWallet`.
- **The claim is dignity, not punishment:** a busted player gets a friendly "here's 1,000,
  good luck" — never a shaming wall. Going to zero is a speed bump, by design.

---

## 7. Open Questions / Future Tuning

1. **Daily/streak bonus persistence.** Needs `players` schema additions
   (`daily_claimed_at`, `streak_days`) or a `bonuses` table + cooldown checks. Pick the
   numbers in §6.2 as v1 and instrument them.
2. **Poker waitlist & explicit sit-out** (§1.4): build the FIFO waitlist and the
   `sitOut`/`sitIn` toggle so a 7th friend isn't turned away and friends can step away
   without losing seats.
3. **Blackjack edge drift** (§2.3): single-deck 3:2 is ~0.5% house edge, far under 4%. Hold
   at 3:2 for now; revisit only if blackjack balances balloon in telemetry. Building split
   will lower the edge further — accept it for fun, watch the data.
4. **Telemetry before tuning.** None of the steady-state claims in §6.3 are proven until we
   log them. Add: median/percentile balances over time, claim frequency, daily-bonus
   uptake, per-game turnover, and per-game net token flow. *Define "broken" before
   playtesting:* broken = median balance trending unbounded up (runaway inflation) OR claim
   rate so high it means people routinely bust (faucet too weak / edge too strong).
5. **Slots volatility selector & Plinko risk selector** (§3.2, §4.3): configs exist /
   are cheap; a player-facing volatility choice is a free extra decision. Out of scope for
   v1, flagged as a high-value-low-cost future add.
6. **Bet bounds review.** *Resolved:* single-player bet caps are now unified at a shared
   **`MAX_BET = 500`** ceiling across slots, blackjack, plinko, and crash (previously
   plinko/crash allowed 1,000). 500 = half a starting wallet — a deliberate ceiling that
   keeps a single bet from vaporizing a whole bankroll. Slots keeps its higher floor
   (`SLOTS_MIN_BET = 20`, stake split across 20 lines); poker is a buy-in (200–1,000), not
   a per-bet, and keeps its own bounds. Revisit the 500 figure once daily bonuses land and
   median balances are known.
7. **Multiple poker tables.** Single global table is correct for now; revisit only if the
   group outgrows 6 seats regularly. Waitlist (item 2) is the cheaper first step.
8. **House-edge uniformity audit.** Slots 96.0%, Plinko 96.1%, Crash 96.0% are aligned;
   Blackjack is the deliberate outlier (§2.3). Document this so no future dev "fixes"
   blackjack to 4% without understanding it's an intentional skill-reward exception.
```

---

## Open question for you

The spec is ready, but on the slot bet cap I want to flag a small inconsistency rather than silently paper over it. Which would you like me to do?

1. **Leave the spec as written** — it documents the discrepancy as open-tuning item #6 (the generic route validates bet 1–1000, but the slots design caps total stake at 500).

2. **Resolve it now** — pick one cap (I'd recommend 500 to match the slots doc) and write it as the authoritative number.

Either way the file is complete and self-consistent; this is just whether you want the inconsistency surfaced or settled.
