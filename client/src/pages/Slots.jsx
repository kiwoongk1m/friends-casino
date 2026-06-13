import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { usePlayer } from '../player.jsx';
// Single source of truth for display names, paylines and paytable — the same
// config object the server's engine spins against (pure data, no node deps).
import config from '../../../server/src/slots2/config.medium.js';
import { FreeSpinsBonus, PickBonus, HoldWinBonus } from './SlotsBonus.jsx';

const { display, paylines, paytable } = config;

const QUICK_BETS = [20, 50, 100, 200, 500];
const ROYALS = ['A', 'K', 'Q', 'J', 'T'];
const SYMBOLS = Object.keys(paytable); // pool of symbols for the spinning blur

const FILLER_ROWS = 18; // random symbols a reel scrolls past before its landing 3
const SPIN_FIRST_MS = 1300; // reel 1's roll duration
const SPIN_STAGGER_MS = 260; // each later reel rolls this much longer (stops later)
const WIN_CYCLE_MS = 1400; // rotate through multiple wins

const randomSymbol = () => SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];
const makeFiller = () => Array.from({ length: FILLER_ROWS }, randomSymbol);

const ATTRACT_WINDOW = [
  ['KEY', 'SEV', 'A'],
  ['Q', 'BAG', 'K'],
  ['DIA', 'SEV', 'J'],
  ['K', 'BAG', 'T'],
  ['A', 'SEV', 'KEY'],
];

function ReelCell({ sym, hit, dim, wild }) {
  return (
    <div
      className={`mv-cell ${ROYALS.includes(sym) ? 'mv-cell-royal' : ''} ${hit ? 'mv-cell-hit' : ''} ${
        dim ? 'mv-cell-dim' : ''
      }`}
    >
      <span>{display[sym] ?? sym}</span>
      {wild && <span className="mv-wild-badge">×{wild}</span>}
    </div>
  );
}

// One reel. At rest it shows the three `final` symbols (with win highlights);
// when `spinId` changes it scrolls a tall strip of filler that decelerates and
// lands exactly on `final`, then calls onRest. The strip end is computed in CSS
// from the cell-size variables so it works at every breakpoint.
function Reel({ final, spinId, durationMs, highlights, onRest }) {
  const [rolling, setRolling] = useState(false);
  const [strip, setStrip] = useState(final); // long filler strip, only while rolling
  const prevSpin = useRef(spinId);
  const finalRef = useRef(final);
  finalRef.current = final;

  useEffect(() => {
    if (spinId === prevSpin.current) return; // ignore the initial mount
    prevSpin.current = spinId;
    // Filler symbols on top, the three target symbols at the bottom; the strip
    // scrolls up so the targets glide into view and settle.
    setStrip([...makeFiller(), ...finalRef.current]);
    setRolling(true);
  }, [spinId]);

  if (rolling) {
    return (
      <div className="mv-reel">
        <div
          key={spinId}
          className="mv-strip mv-strip-rolling"
          style={{
            '--mv-to': `calc(${-FILLER_ROWS} * (var(--mv-cell-h) + var(--mv-gap)))`,
            '--mv-dur': `${durationMs}ms`,
          }}
          onAnimationEnd={() => {
            setRolling(false);
            onRest?.();
          }}
        >
          {strip.map((sym, i) => (
            <ReelCell key={i} sym={sym} />
          ))}
        </div>
      </div>
    );
  }

  // At rest the reel just shows the current target symbols (with highlights).
  return (
    <div className="mv-reel mv-reel-rest">
      <div className="mv-strip">
        {final.map((sym, row) => (
          <ReelCell
            key={row}
            sym={sym}
            hit={highlights?.[row]?.hit}
            dim={highlights?.[row]?.dim}
            wild={highlights?.[row]?.wild}
          />
        ))}
      </div>
    </div>
  );
}

/** Everything worth highlighting, one entry per win component. */
function buildWinEvents(res) {
  const events = res.lineWins.map((w) => ({
    cells: paylines[w.line].slice(0, w.count).map((row, reel) => reel * 3 + row),
    label:
      `Line ${w.line + 1}: ${display[w.symbol]} ×${w.count}` +
      (w.multiplier > 1 ? ` — wild ×${w.multiplier}` : ''),
    amount: w.amount,
  }));
  if (res.scatterPay > 0) {
    const cells = [];
    res.window.forEach((col, reel) =>
      col.forEach((sym, row) => {
        if (sym === 'SCAT') cells.push(reel * 3 + row);
      }),
    );
    events.push({
      cells,
      label: `🚨 Scatter ×${res.scatterCount}`,
      amount: res.scatterPay,
    });
  }
  return events;
}

export default function Slots() {
  const { player, balance, setBalance } = usePlayer();
  const [betInput, setBetInput] = useState('20');
  const [reelTargets, setReelTargets] = useState(ATTRACT_WINDOW); // 5 cols × 3 names
  const [spinNonce, setSpinNonce] = useState(0); // bump to roll the reels
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState(null); // server SpinResult + bet/balance
  const [winIdx, setWinIdx] = useState(0);
  const [bonusQueue, setBonusQueue] = useState([]); // ['freeSpins','pick','holdWin']
  const [bonusIdx, setBonusIdx] = useState(0);
  const [pickAward, setPickAward] = useState(0); // interactive pick, credited server-side
  const [resumePick, setResumePick] = useState(false); // orphaned pick session after refresh
  const [error, setError] = useState('');
  const pendingRef = useRef(null); // server result held until the reels land
  const landedRef = useRef(0); // how many reels have stopped this spin

  const activeBonus = bonusIdx < bonusQueue.length ? bonusQueue[bonusIdx] : null;

  // Resume an interactive Vault Crack left open by a refresh/reconnect: the
  // server still holds the session, so re-open the pick takeover on mount.
  useEffect(() => {
    if (!player) return;
    let alive = true;
    api
      .slotsPickState(player.id)
      .then((st) => {
        if (alive && st && !st.finished) setResumePick(true);
      })
      .catch(() => {}); // 400 = no session, nothing to resume
    return () => {
      alive = false;
    };
  }, [player?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function onSpin() {
    const bet = Math.trunc(Number(betInput));
    if (!Number.isFinite(bet) || bet < 20 || bet > 500) {
      setError('Bet must be between 20 and 500');
      return;
    }
    setSpinning(true);
    setError('');
    setResult(null);
    setWinIdx(0);
    setBonusQueue([]);
    setBonusIdx(0);
    setPickAward(0);
    landedRef.current = 0;
    try {
      const res = await api.spinSlots(player.id, bet);
      // res.balance already reflects the base credit (lines + scatter + free
      // spins + hold&win); the pick award is credited later by the server.
      setBalance(res.balance);
      // Hold the result until the reels finish rolling, then start them.
      pendingRef.current = res;
      setReelTargets(res.window);
      setSpinNonce((n) => n + 1);
    } catch (err) {
      setReelTargets(ATTRACT_WINDOW);
      setError(err.message);
      setSpinning(false);
    }
  }

  // Each reel reports when it stops; once all five have landed, reveal the
  // wins and queue any bonuses (free spins → pick → hold & win).
  function onReelRest() {
    landedRef.current += 1;
    if (landedRef.current < 5) return;
    const res = pendingRef.current;
    setSpinning(false);
    if (!res) return;
    setResult(res);
    const queue = [];
    if (res.freeSpins) queue.push('freeSpins');
    if (res.pick) queue.push('pick'); // res.pick = { pending, boxes }
    if (res.holdWin) queue.push('holdWin');
    setBonusQueue(queue);
    setBonusIdx(0);
  }

  // Step to the next queued bonus. The wallet badge updates itself: base
  // components arrived with the spin response, and the pick award is pushed
  // live over the socket by the server's choose route — so there's nothing to
  // credit here, only sequencing. We record the pick award purely to show the
  // correct grand total in the post-bonus banner.
  function advanceBonus(award) {
    if (activeBonus === 'pick' && Number.isFinite(award)) setPickAward(award);
    setBonusIdx((i) => i + 1);
  }

  // Engine totalPayout excludes the deferred pick award; add it back for the
  // banner once the interactive round has resolved.
  const grandTotal = result ? result.totalPayout + pickAward : 0;
  const bonusesPending = bonusQueue.length > 0 && bonusIdx < bonusQueue.length;

  const winEvents = result && !spinning ? buildWinEvents(result) : [];
  const activeWin = winEvents.length ? winEvents[winIdx % winEvents.length] : null;

  // Cycle through wins one at a time when there are several.
  useEffect(() => {
    if (winEvents.length < 2) return;
    const id = setInterval(() => setWinIdx((i) => (i + 1) % winEvents.length), WIN_CYCLE_MS);
    return () => clearInterval(id);
  }, [result, winEvents.length]);

  // cell index -> wild multiplier, for the ×2/×3 badges
  const wildAt = {};
  if (result && !spinning) {
    for (const w of result.wilds ?? []) wildAt[w.cell] = w.multiplier;
  }

  // Per-reel highlight info (hit / dim / wild for its three rows), applied once
  // the reel has stopped. No highlights while spinning or before a result.
  function reelHighlights(r) {
    if (!result || spinning) return undefined;
    return [0, 1, 2].map((row) => {
      const cell = r * 3 + row;
      const hit = Boolean(activeWin?.cells.includes(cell));
      return { hit, dim: activeWin && !hit, wild: wildAt[cell] };
    });
  }

  const bet = Math.trunc(Number(betInput));

  return (
    <div className="slots">
      <h1>🎰 Midnight Vault</h1>
      <p className="muted">3×5 reels · 20 lines · crack the vault</p>

      <div className="mv-stage">
        <div className="mv-grid">
          {reelTargets.map((col, r) => (
            <Reel
              key={r}
              final={col}
              spinId={spinNonce}
              durationMs={SPIN_FIRST_MS + r * SPIN_STAGGER_MS}
              highlights={reelHighlights(r)}
              onRest={onReelRest}
            />
          ))}
        </div>

        {((activeBonus && result) || resumePick) && (
          <div className="mv-overlay">
            <div className="mv-overlay-card mv-bonus-card">
              {activeBonus === 'freeSpins' && result && (
                <FreeSpinsBonus freeSpins={result.freeSpins} onDone={advanceBonus} />
              )}
              {(activeBonus === 'pick' || resumePick) && (
                <PickBonus
                  playerId={player.id}
                  boxes={result?.pick?.boxes}
                  onDone={(award) => {
                    setResumePick(false);
                    advanceBonus(award);
                  }}
                />
              )}
              {activeBonus === 'holdWin' && result && (
                <HoldWinBonus holdWin={result.holdWin} onDone={advanceBonus} />
              )}
            </div>
          </div>
        )}
      </div>

      <div className="result-line">
        {error && <span className="text-lose">{error}</span>}
        {!error && result && bonusesPending && (
          <span className="mv-banner-win">Bonus in play…</span>
        )}
        {!error && result && !bonusesPending && grandTotal > 0 && (
          <span className="mv-banner-win">WIN +{grandTotal.toLocaleString()} 🪙</span>
        )}
        {!error && result && !bonusesPending && grandTotal === 0 && (
          <span className="text-lose">No win — lost {result.bet} 🪙</span>
        )}
        {!error && !result && !spinning && <span className="muted">Place your bet</span>}
        {!error && !result && spinning && <span className="muted">Spinning…</span>}
      </div>

      <div className="mv-win-detail">
        {activeWin && !bonusesPending && (
          <span>
            {activeWin.label} — +{activeWin.amount.toLocaleString()} 🪙
            {winEvents.length > 1 && (
              <span className="muted"> ({(winIdx % winEvents.length) + 1}/{winEvents.length})</span>
            )}
          </span>
        )}
      </div>

      <div className="bet-row">
        {QUICK_BETS.map((b) => (
          <button
            key={b}
            className={`btn btn-small ${bet === b ? 'btn-active' : ''}`}
            onClick={() => setBetInput(String(b))}
            disabled={spinning}
          >
            {b}
          </button>
        ))}
      </div>

      <div className="crash-bet-form">
        <input
          type="number"
          min="20"
          max="500"
          step="20"
          value={betInput}
          onChange={(e) => setBetInput(e.target.value)}
          disabled={spinning}
        />
        <button
          className="btn btn-spin"
          onClick={onSpin}
          disabled={spinning || balance === null || balance < bet}
        >
          {spinning ? 'Spinning…' : `Spin for ${Number.isFinite(bet) ? bet : '?'} 🪙`}
        </button>
      </div>
      {balance !== null && !spinning && balance < bet && (
        <p className="muted">Not enough tokens — grab free tokens from the wallet up top.</p>
      )}

      <Paytable />
    </div>
  );
}

function Paytable() {
  return (
    <details className="paytable">
      <summary>Paytable &amp; features</summary>
      <p className="muted">
        20 fixed paylines, left to right, 3+ in a row from reel 1. Pays are × line bet
        (line bet = stake ÷ 20). Highest win per line; line wins add up.
      </p>
      <table>
        <thead>
          <tr>
            <th></th>
            <th>×3</th>
            <th>×4</th>
            <th>×5</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(paytable).map(([sym, pays]) => (
            <tr key={sym}>
              <td>{display[sym]}</td>
              <td>{pays[3]}</td>
              <td>{pays[4]}</td>
              <td>{pays[5]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table>
        <tbody>
          <tr>
            <td>🃏 Wild</td>
            <td>Reels 2–4, swaps for any pay symbol; carries ×2/×3 — multipliers stack.</td>
          </tr>
          <tr>
            <td>🚨 Alarm</td>
            <td>Scatter: 3/4/5 pay 6/25/100× stake and award 8/12/16 free spins with a rising Heat multiplier (up to ×10).</td>
          </tr>
          <tr>
            <td>🧰 Crate</td>
            <td>On reels 1+3+5: Vault Crack — pick deposit boxes for prizes until the alarm trips.</td>
          </tr>
          <tr>
            <td>🪙 Coin</td>
            <td>6+ trigger Lockdown respins; coins lock in with values up to MAJOR 200×, fill the board for the 250× GRAND.</td>
          </tr>
        </tbody>
      </table>
    </details>
  );
}
