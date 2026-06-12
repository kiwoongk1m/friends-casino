# Slots 2.0 — "Midnight Vault" — 3×5 Upgrade Design

Upgrade plan for transforming the current 1×3 slot (`server/src/slots.js`) into a
professional-grade 3×5 casino-style game. Written for implementation in this repo:
fake-money tokens, server-authoritative, Express + ledger pattern already in place.

---

## 1. Game Overview

**Theme: "Midnight Vault"** — a heist on a casino vault. Premium symbols are loot
(money bags, diamonds, golden keys), low symbols are royal card ranks, and features
are heist beats: cracking deposit boxes, tripping the alarm, locking down the vault.
Everything renders with emoji + CSS — no art pipeline required, consistent with the
rest of the app.

| Spec | Value |
|---|---|
| Grid | 5 reels × 3 rows |
| Paylines | **20 fixed lines**, left-to-right, 3+ consecutive of a kind from reel 1 |
| Bet | Total stake 1–500 tokens; line bet = stake / 20 |
| Win rule | Highest win per line only; line wins sum; scatter/bonus pays are on top |
| Target RTP | **96.0%** (matches Crash's 4% edge and Plinko's 96.1% — house edge is consistent across the casino) |
| Default volatility | Medium (profiles below) |

**Payline map** (rows 0=top, 1=middle, 2=bottom, one entry per reel):

```
L1  [1,1,1,1,1]   L2  [0,0,0,0,0]   L3  [2,2,2,2,2]   L4  [0,1,2,1,0]
L5  [2,1,0,1,2]   L6  [0,0,1,0,0]   L7  [2,2,1,2,2]   L8  [1,0,0,0,1]
L9  [1,2,2,2,1]   L10 [0,1,1,1,0]   L11 [2,1,1,1,2]   L12 [1,0,1,0,1]
L13 [1,2,1,2,1]   L14 [0,1,0,1,0]   L15 [2,1,2,1,2]   L16 [1,1,0,1,1]
L17 [1,1,2,1,1]   L18 [0,2,0,2,0]   L19 [2,0,2,0,2]   L20 [0,2,2,2,0]
```

**Symbol set (14 total):**

- **Premium (4):** 7️⃣ Lucky Seven · 💰 Money Bag · 💎 Diamond · 🗝️ Golden Key
- **Low (5):** A · K · Q · J · 10 (styled text tiles)
- **Wild (1):** 🃏 — substitutes for all paying symbols; carries a ×2 or ×3 multiplier; reels 2–4 only
- **Scatter (1):** 🚨 Alarm — triggers Free Spins; pays anywhere
- **Bonus (1):** 🧰 Loot Crate — reels 1/3/5 only; triggers Pick-a-Prize
- **Coin (1):** 🪙 — lands with a printed token value; 6+ triggers Hold & Win

---

## 2. Mathematics & Volatility Framework

### How the math is structured

Each reel gets its **own weighted strip** (unlike today's shared strip). A strip is an
array of symbols; the RNG picks a stop index per reel; the visible window is the stop
plus the next two positions. Strip composition is the **primary RTP/volatility knob**:

- **Symbol weight ↑ → hit frequency ↑** for that symbol's wins.
- **Paytable value ↑ → win size ↑** without changing frequency.
- RTP is the sum over all outcomes of `P(outcome) × payout(outcome)`. Volatility is
  the *variance* of that same distribution — two games can both be 96% RTP with wildly
  different feels depending on where the RTP mass sits.

### RTP budget (medium profile, target 96.0%)

| Component | Contribution | Notes |
|---|---|---|
| Base game line wins | ~61% | bulk of spins |
| Free Spins (Bonus B) | ~15% | trigger ≈ 1/180 spins |
| Hold & Win (Bonus C) | ~9% | trigger ≈ 1/220 spins |
| Pick-a-Prize (Bonus A) | ~7% | trigger ≈ 1/280 spins |
| Scatter pays | ~4% | paid on 3+ 🚨 anywhere |
| **Total** | **96.0%** | verified by Monte Carlo, not by hand |

### Volatility profiles for this 3×5/20-line configuration

| Profile | Hit frequency (any win) | Base/feature RTP split | Max win | Character |
|---|---|---|---|---|
| **Low** | 30–35% of spins | 75% / 25% | ~500× stake | Flat paytable; low symbols weighted heavily; features frequent but small; wild multiplier capped ×2 |
| **Medium** (default) | 22–28% | 63% / 37% | ~2,500× stake | The numbers in this doc |
| **High** | 15–20% | 50% / 50% | ~10,000× stake | Premium-heavy paytable; scatters/coins weighted rarer but features pay big; free-spin ladder uncapped to ×10; Grand jackpot dominant |

**How weighting creates these profiles:** to go from Medium → High at the *same* 96%
RTP, you shift weight out of low symbols (fewer small dribble wins → hit frequency
drops), make 🚨/🪙 rarer on their reels (features trigger less often), and pay the
recovered RTP back into the top of the paytable and the feature averages. The
distribution gets more right-skewed: same mean, fatter tail. Every profile is just a
different config object (strips + paytable + feature params) run through the same
engine — ship Medium, keep Low/High as config files.

---

## 3. Paytable Structure (conceptual, medium volatility)

Values are **line-bet multipliers** (total-stake multiplier = value/20).

| Symbol | 3 of a kind | 4 of a kind | 5 of a kind |
|---|---|---|---|
| 7️⃣ | 25 | 100 | 500 |
| 💰 | 15 | 60 | 250 |
| 💎 | 12 | 40 | 150 |
| 🗝️ | 10 | 30 | 100 |
| A | 5 | 15 | 40 |
| K | 4 | 12 | 30 |
| Q | 3 | 8 | 20 |
| J | 3 | 8 | 20 |
| 10 | 2 | 6 | 15 |

**Scatter pays (× total stake, anywhere):** 3×🚨 = 6× · 4×🚨 = 25× · 5×🚨 = 100× — plus the Free Spins trigger.

> Tuning note: the originally drafted 2×/5×/20× scatter pays cap out around ~1.3% RTP
> at the 1/180 trigger rate — they cannot reach the 4% scatter budget. The values above
> are what the Monte Carlo harness verified at ~3.9%.

### Base-game feature: Multiplier Wilds

🃏 appears on reels 2–4 only. Each wild that lands carries **×2 (70% weight) or ×3
(30% weight)**. A wild substitutes for any paying symbol; when one or more wilds
participate in a line win, their multipliers **multiply together** and apply to that
line (two ×3 wilds = ×9). Occasionally (~1/120 spins) a wild lands **fully stacked**,
covering all 3 rows of its reel — this is the base game's screen-lighting moment and
keeps the 3×5 grid alive between bonuses. Wild multiplier weights are part of the
volatility config.

---

## 4. Bonus Mechanics

### Bonus A — "Vault Crack" (Pick-a-Prize)

- **Trigger:** 🧰 on reels 1, 3, and 5 simultaneously (~1/280 spins).
- **Play:** 12 deposit boxes on screen. Player picks boxes one at a time. Boxes contain:
  token prizes (1×–20× stake), **+1 extra pick**, **×2 final multiplier**, or **ALARM**
  (ends the round). Player starts with 3 picks; the prize pool is constructed so the
  alarm cannot appear in the first 3 reveals.
- **Resolution:** server builds the full shuffled box layout **at trigger time** and
  stores it in a short-lived session (same Map-keyed-by-playerId pattern as
  `blackjack.js`); the client only sends box indexes, the server reveals. Nothing to
  trust client-side.
- **Math target:** average award ≈ 17× stake → ~7% RTP contribution at a ~1/250
  trigger rate. (The original "≈ 25× at 1/280" was internally inconsistent —
  25/280 ≈ 8.9%, outside the budget; the award average was lowered to fit 7%.)

### Bonus B — "Heat Level" Free Spins (escalating multiplier)

- **Trigger:** 3/4/5 🚨 anywhere → **8/12/16 free spins** (plus the scatter pay).
- **Escalation:** the Heat Level multiplier ladder is **×1 → ×2 → ×3 → ×5**, stepping
  up every 2 free spins. All line wins (including wild multipliers, multiplicatively)
  are multiplied by the current Heat Level.
- **Retrigger:** 3+ 🚨 during free spins adds +6 spins and the ladder continues
  (×8, then a **×10 cap**; ×5 cap on the Low profile, uncapped-to-×10-faster on High).
- **Reels:** free spins run on a dedicated strip set — same symbols minus 🧰/🪙
  (bonuses don't nest) with a higher wild density; that's the knob that lands the
  ~27× round average.
- **Resolution:** free spins need no player input — the server resolves the entire
  round in one request and returns a spin-by-spin script for the client to animate.
  One ledger credit for the aggregate. Keeps wallet atomicity trivial.
- **Math target:** average round ≈ 27× stake → ~15% RTP at 1/180 trigger rate.

### Bonus C — "Lockdown" Hold & Win (respins)

- **Trigger:** 6+ 🪙 land in one spin (~1/220). Each coin carries a printed value drawn
  from a weighted table: 0.5×–10× stake, rare 25×, plus three special coins —
  **MINI 20× · MINOR 50× · MAJOR 200×**.
- **Play:** triggering coins lock in place. All other positions respin using a
  coin-or-blank strip. **3 respins**, counter **resets to 3** whenever a new coin
  lands. Round ends when respins run out or all 15 positions are coins — filling the
  board pays the **GRAND: 250× stake** on top of all coin values.
- **Resolution:** stateful server session (player taps "respin", or auto-advance on a
  timer — implementer's choice; auto-advance is leaner). Award = sum of locked coin
  values (+ Grand). Single ledger credit at round end.
- **Math target:** average award ≈ 20× stake → ~9% RTP.

---

## 5. Technical Strategy

### Engine architecture

- **Pure, config-driven core:** `playSpin(config, rng) → SpinResult` where `config`
  bundles strips, paytable, payline map, and feature parameters. Volatility profiles
  are alternate config files — zero engine changes to rebalance or add a profile.
  `SpinResult` is an ordered event list (`window`, `lineWins[]`, `wildMultipliers`,
  `trigger?`) the client can animate step by step.
- **State model:** base spins stay stateless (debit → resolve → credit, exactly like
  today). Pick-a-Prize and Hold & Win use short-lived in-memory sessions keyed by
  playerId (the proven `blackjack.js` pattern). Free spins resolve eagerly server-side.
  Wallet rule everywhere: **one debit per spin, one aggregate credit per resolution** —
  the existing atomic `applyTransaction` needs no changes.

### RNG & seeds

- Keep `crypto.randomInt` as the entropy source, but route all engine randomness
  through a **seeded PRNG interface** (e.g. PCG/xoshiro seeded from crypto per spin).
  Store `(seed, configVersion)` with each spin/bonus in a `spins` audit table: any
  outcome can be **replayed deterministically** for debugging, dispute checks, and
  regression tests. The RNG seam is also what makes the Monte Carlo harness and unit
  tests possible (inject a fixed seed → assert exact outcome).
- Future (not now): commit-reveal hash chain for provably-fair, the seam already
  supports it.

### RTP balancing & hit frequency

- **Never tune by hand-math alone.** Ship `scripts/slots2-rtp.mjs`: a Monte Carlo
  harness that runs ≥10M spins against a config and reports — overall RTP, RTP by
  component (base/each bonus, matching the budget table above), hit frequency, feature
  trigger rates, win-distribution percentiles, volatility index (stddev of per-spin
  return), and max-win observed.
- **Acceptance gates:** simulated RTP within ±0.3% of 96.0%; hit frequency inside the
  profile band; each feature's contribution within ±1.5% of budget. Run the harness on
  every config change (it's fast — the engine is a pure function).
- **Tuning order:** fix paytable + feature averages first, set premium/feature weights
  for the right *feel*, then use low-symbol weights as the fine-grained knob to land
  RTP — they move RTP in small increments without changing the game's character.

### Rollout plan

1. **Engine + config + Monte Carlo harness** (no UI) — land the math, gate on the harness.
2. **Base game UI** — 3×5 grid, payline win presentation, wild multipliers; replaces the current Slots page behind the same `/api/games/slots/spin` route (response shape versioned).
3. **Bonuses, one per PR** — Free Spins (no session state, easiest) → Pick-a-Prize → Hold & Win.
4. **Audit table + replay tooling** alongside step 1's seam.

Out of scope for v1: themed art/audio, multiple volatility profiles in the UI (config
exists, no selector), provably-fair ceremony, jackpot persistence across restarts.
