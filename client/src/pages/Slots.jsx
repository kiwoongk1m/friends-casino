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
const SHUFFLE_SYMBOLS = Object.keys(paytable); // what cycles while reels spin

const SHUFFLE_MS = 70; // symbol churn while a reel spins
const FIRST_STOP_MS = 600; // reel 1 stops after this
const STAGGER_MS = 180; // each later reel stops this much later
const WIN_CYCLE_MS = 1400; // rotate through multiple wins

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const randomSymbol = () =>
  SHUFFLE_SYMBOLS[Math.floor(Math.random() * SHUFFLE_SYMBOLS.length)];
const randomColumn = () => [randomSymbol(), randomSymbol(), randomSymbol()];

const ATTRACT_WINDOW = [
  ['KEY', 'SEV', 'A'],
  ['Q', 'BAG', 'K'],
  ['DIA', 'SEV', 'J'],
  ['K', 'BAG', 'T'],
  ['A', 'SEV', 'KEY'],
];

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
  const [grid, setGrid] = useState(ATTRACT_WINDOW); // 5 columns × 3 symbol names
  const [spinningReels, setSpinningReels] = useState([false, false, false, false, false]);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState(null); // server SpinResult + bet/balance
  const [winIdx, setWinIdx] = useState(0);
  const [bonusQueue, setBonusQueue] = useState([]); // ['freeSpins','pick','holdWin']
  const [bonusIdx, setBonusIdx] = useState(0);
  const [pickAward, setPickAward] = useState(0); // interactive pick, credited server-side
  const [resumePick, setResumePick] = useState(false); // orphaned pick session after refresh
  const [error, setError] = useState('');
  const spinningRef = useRef(spinningReels);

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

  const setReelSpin = (next) => {
    spinningRef.current = next;
    setSpinningReels(next);
  };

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
    setReelSpin([true, true, true, true, true]);
    const shuffle = setInterval(() => {
      setGrid((g) => g.map((col, r) => (spinningRef.current[r] ? randomColumn() : col)));
    }, SHUFFLE_MS);
    try {
      const res = await api.spinSlots(player.id, bet);
      // Server already resolved everything — stop the reels one by one.
      for (let r = 0; r < 5; r++) {
        await sleep(r === 0 ? FIRST_STOP_MS : STAGGER_MS);
        setGrid((g) => g.map((col, i) => (i === r ? res.window[r] : col)));
        setReelSpin(spinningRef.current.map((s, i) => (i === r ? false : s)));
      }
      clearInterval(shuffle);
      // res.balance already reflects the base credit (lines + scatter + free
      // spins + hold&win). The pick award is credited later by the server when
      // the interactive round resolves; PickBonus pushes that balance up.
      setBalance(res.balance);
      setResult(res);
      // Queue bonuses in engine order: free spins → pick → hold & win.
      const queue = [];
      if (res.freeSpins) queue.push('freeSpins');
      if (res.pick) queue.push('pick'); // res.pick = { pending, boxes }
      if (res.holdWin) queue.push('holdWin');
      setBonusQueue(queue);
      setBonusIdx(0);
    } catch (err) {
      clearInterval(shuffle);
      setReelSpin([false, false, false, false, false]);
      setGrid(ATTRACT_WINDOW);
      setError(err.message);
    } finally {
      setSpinning(false);
    }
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

  const bet = Math.trunc(Number(betInput));

  return (
    <div className="slots">
      <h1>🎰 Midnight Vault</h1>
      <p className="muted">3×5 reels · 20 lines · crack the vault</p>

      <div className="mv-stage">
        <div className="mv-grid">
          {grid.map((col, r) => (
            <div key={r} className={`mv-reel ${spinningReels[r] ? 'mv-reel-spinning' : ''}`}>
              {col.map((sym, row) => {
                const cell = r * 3 + row;
                const hit = activeWin?.cells.includes(cell);
                const dim = activeWin && !hit;
                return (
                  <div
                    key={row}
                    className={`mv-cell ${ROYALS.includes(sym) ? 'mv-cell-royal' : ''} ${
                      hit ? 'mv-cell-hit' : ''
                    } ${dim ? 'mv-cell-dim' : ''}`}
                  >
                    <span>{display[sym] ?? sym}</span>
                    {wildAt[cell] && <span className="mv-wild-badge">×{wildAt[cell]}</span>}
                  </div>
                );
              })}
            </div>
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
