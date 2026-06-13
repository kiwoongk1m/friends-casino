// Interactive bonus presentations for Slots 2.0 "Midnight Vault".
//
// Three takeover views that replace the old summary overlay:
//   - FreeSpinsBonus : animated step-through of the engine's resolved script
//   - PickBonus      : genuinely interactive, server-revealed deposit boxes
//   - HoldWinBonus   : respin presentation of the already-paid coin grid
//
// FreeSpins and HoldWin are pure client animations over data the server
// already resolved & paid — they always END on the engine's paid total and are
// skippable. Pick is real player input: it calls the server to reveal boxes;
// unopened contents never reach the client.

import { useEffect, useMemo, useRef, useState } from 'react';
import config from '../../../server/src/slots2/config.medium.js';
import { api } from '../api.js';

const { display } = config;
const ROYALS = ['A', 'K', 'Q', 'J', 'T'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tokens = (n) => Number(n).toLocaleString();

// One 3×5 window, optionally with win highlights, wild badges, and locked
// cells. `window` is 5 columns of 3 symbol names (engine shape).
function ReelWindow({ window: win, hitCells, wildAt, spinningReels, lockedCells, coinAt }) {
  return (
    <div className="mv-grid mv-bonus-grid">
      {win.map((col, r) => (
        <div key={r} className={`mv-reel ${spinningReels?.[r] ? 'mv-reel-spinning' : ''}`}>
          {col.map((sym, row) => {
            const cell = r * 3 + row;
            const hit = hitCells?.has(cell);
            const dim = hitCells && hitCells.size > 0 && !hit;
            const locked = lockedCells?.has(cell);
            const coin = coinAt?.[cell];
            return (
              <div
                key={row}
                className={`mv-cell ${ROYALS.includes(sym) ? 'mv-cell-royal' : ''} ${
                  hit ? 'mv-cell-hit' : ''
                } ${dim ? 'mv-cell-dim' : ''} ${locked ? 'mv-cell-locked' : ''}`}
              >
                <span>{coin ? '🪙' : display[sym] ?? sym}</span>
                {coin && <span className="mv-coin-value">{coin}</span>}
                {wildAt?.[cell] && <span className="mv-wild-badge">×{wildAt[cell]}</span>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

const cellsForWin = (lineWin) =>
  config.paylines[lineWin.line].slice(0, lineWin.count).map((row, reel) => reel * 3 + row);

// --------------------------------------------------------------------------
// Free Spins — "Heat Level" animated step-through.
// --------------------------------------------------------------------------

const FS_REEL_STAGGER = 140;
const FS_HOLD_MS = 950; // dwell on a resolved spin before the next

export function FreeSpinsBonus({ freeSpins, onDone }) {
  const { spins, totalSpins, spinsAwarded, total } = freeSpins;
  const [idx, setIdx] = useState(0); // current free-spin index
  const [phase, setPhase] = useState('spinning'); // 'spinning' | 'resolved'
  const [running, setRunning] = useState(0);
  const [skipped, setSkipped] = useState(false);
  const skipRef = useRef(false);
  const ladder = config.freeSpins.ladder;

  useEffect(() => {
    let cancelled = false;
    async function run() {
      let acc = 0;
      for (let i = 0; i < spins.length; i++) {
        if (skipRef.current || cancelled) break;
        setIdx(i);
        setPhase('spinning');
        // stagger reel stops
        await sleep(FS_REEL_STAGGER * 5);
        if (skipRef.current || cancelled) break;
        setPhase('resolved');
        acc += spins[i].amount;
        setRunning(acc);
        await sleep(FS_HOLD_MS);
      }
      if (cancelled) return;
      // Always land on the exact engine total.
      setRunning(total);
      setSkipped(true);
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [spins, total]);

  const skip = () => {
    skipRef.current = true;
    setSkipped(true);
    setRunning(total);
  };

  const spin = spins[idx];
  const heatStep = ladder.indexOf(spin.heat);
  const hitCells =
    phase === 'resolved'
      ? new Set(spin.lineWins.flatMap(cellsForWin))
      : new Set();
  const wildAt = {};
  if (phase === 'resolved') for (const w of spin.wilds ?? []) wildAt[w.cell] = w.multiplier;
  const spinning = phase === 'spinning'
    ? [true, true, true, true, true]
    : [false, false, false, false, false];

  return (
    <div className="mv-bonus mv-bonus-fs">
      <div className="mv-bonus-head">
        <span className="mv-overlay-title">🚨 FREE SPINS</span>
        <span className="mv-bonus-sub">
          Spin {Math.min(idx + 1, totalSpins)} / {totalSpins}
          {totalSpins > spinsAwarded && <span className="mv-retrig-tag"> · retriggered</span>}
        </span>
      </div>

      <div className="mv-heat-ladder">
        {ladder.map((h, i) => (
          <span
            key={i}
            className={`mv-heat-step ${i === heatStep ? 'mv-heat-current' : ''} ${
              i < heatStep ? 'mv-heat-past' : ''
            }`}
          >
            ×{h}
          </span>
        ))}
      </div>

      <ReelWindow window={spin.window} hitCells={hitCells} wildAt={wildAt} spinningReels={spinning} />

      <div className="mv-bonus-status">
        <span className="mv-heat-now">Heat ×{spin.heat}</span>
        {phase === 'resolved' && spin.retrigger && (
          <span className="mv-retrig-call">+{config.freeSpins.retriggerSpins} SPINS!</span>
        )}
        {phase === 'resolved' && spin.amount > 0 && (
          <span className="mv-spin-win">+{tokens(spin.amount)} 🪙</span>
        )}
      </div>

      <div className="mv-bonus-total">Free spins total +{tokens(running)} 🪙</div>

      <div className="mv-bonus-actions">
        {!skipped ? (
          <button className="btn btn-small" onClick={skip}>Skip</button>
        ) : (
          <button className="btn" onClick={() => onDone(total)}>Collect +{tokens(total)} 🪙</button>
        )}
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------
// Pick-a-Prize — interactive, server-revealed vault boxes.
// --------------------------------------------------------------------------

const PICK_LABEL = {
  ALARM: '🚨',
  EXTRA_PICK: '+1',
  DOUBLE: '×2',
};

function boxFace(rev) {
  if (!rev) return '🧰';
  if (rev.content === 'PRIZE') return `${rev.mult}×`;
  return PICK_LABEL[rev.content] ?? '🧰';
}

export function PickBonus({ playerId, boxes, onDone }) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState(false);
  const [error, setError] = useState('');

  // Resume on mount (covers reconnect/refresh — the server is the source of truth).
  useEffect(() => {
    let alive = true;
    api
      .slotsPickState(playerId)
      .then((s) => alive && setState(s))
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [playerId]);

  const revealedBy = {};
  for (const rev of state?.revealed ?? []) revealedBy[rev.box] = rev;

  async function choose(box) {
    if (busy || revealedBy[box] || state?.finished) return;
    setBusy(true);
    setError('');
    try {
      const next = await api.slotsPickChoose(playerId, box);
      setState(next);
      const justOpened = next.revealed.find((r) => r.box === box);
      if (justOpened?.content === 'ALARM') {
        setAlarm(true);
        await sleep(900);
        setAlarm(false);
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (!state) {
    return (
      <div className="mv-bonus mv-bonus-pick">
        <span className="mv-overlay-title">🧰 VAULT CRACK</span>
        <p className="muted">{error || 'Opening the vault…'}</p>
      </div>
    );
  }

  const total = boxes ?? state.boxes;
  return (
    <div className={`mv-bonus mv-bonus-pick ${alarm ? 'mv-alarm-flash' : ''}`}>
      <div className="mv-bonus-head">
        <span className="mv-overlay-title">🧰 VAULT CRACK</span>
        <span className="mv-bonus-sub">
          {state.finished ? 'Round over' : `${state.picksRemaining} pick${state.picksRemaining === 1 ? '' : 's'} left`}
          {state.multiplier > 1 && <span className="mv-mult-tag"> · ×{state.multiplier}</span>}
        </span>
      </div>

      <div className="mv-vault-grid">
        {Array.from({ length: total }, (_, i) => {
          const rev = revealedBy[i];
          const isAlarm = rev?.content === 'ALARM';
          return (
            <button
              key={i}
              className={`mv-vault-box ${rev ? 'mv-box-open' : ''} ${isAlarm ? 'mv-box-alarm' : ''} ${
                rev?.content === 'PRIZE' ? 'mv-box-prize' : ''
              }`}
              onClick={() => choose(i)}
              disabled={busy || Boolean(rev) || state.finished}
            >
              {boxFace(rev)}
            </button>
          );
        })}
      </div>

      <div className="mv-bonus-status">
        <span className="mv-spin-win">Running +{tokens(state.runningTotal)} 🪙</span>
        {state.multiplier > 1 && <span className="mv-mult-now">×{state.multiplier} multiplier</span>}
        {state.alarmHit && <span className="mv-retrig-call">🚨 ALARM — vault sealed</span>}
      </div>

      {error && <p className="text-lose">{error}</p>}

      {state.finished && (
        <div className="mv-bonus-actions">
          <div className="mv-bonus-total">Vault award +{tokens(state.award ?? state.runningTotal)} 🪙</div>
          <button className="btn" onClick={() => onDone(state.award ?? state.runningTotal)}>
            Collect
          </button>
        </div>
      )}
    </div>
  );
}

// --------------------------------------------------------------------------
// Hold & Win — "Lockdown" respin presentation.
// --------------------------------------------------------------------------

const HW_RESPIN_MS = 850;

// Reconstruct a per-step view of the grid from the engine's coin list + respin
// log. The engine resolves coin VALUES eagerly but the respin log only records
// how many landed each respin, not which cells — so we reveal coins in cell
// order, `landed` per respin, which preserves the count animation and always
// ends on the exact paid set. (Cosmetic ordering only; totals are authoritative.)
function buildHoldWinSteps(holdWin) {
  const coins = [...holdWin.coins].sort((a, b) => a.cell - b.cell);
  const triggerCount = coins.length - holdWin.respins.reduce((n, r) => n + r.landed, 0);
  const steps = [];
  let revealed = coins.slice(0, triggerCount);
  steps.push({ coins: revealed.slice(), landed: triggerCount, respinsLeft: holdWin.respins[0]?.respinsLeft ?? 0, isTrigger: true });
  let cursor = triggerCount;
  for (const r of holdWin.respins) {
    revealed = revealed.concat(coins.slice(cursor, cursor + r.landed));
    cursor += r.landed;
    steps.push({ coins: revealed.slice(), landed: r.landed, respinsLeft: r.respinsLeft, isTrigger: false });
  }
  return steps;
}

export function HoldWinBonus({ holdWin, onDone }) {
  const steps = useMemo(() => buildHoldWinSteps(holdWin), [holdWin]);
  const [step, setStep] = useState(0);
  const [spinning, setSpinning] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const skipRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      for (let i = 1; i < steps.length; i++) {
        if (skipRef.current || cancelled) break;
        setSpinning(true);
        await sleep(HW_RESPIN_MS * 0.6);
        if (skipRef.current || cancelled) break;
        setSpinning(false);
        setStep(i);
        await sleep(HW_RESPIN_MS * 0.4);
      }
      if (cancelled) return;
      setStep(steps.length - 1);
      setSkipped(true);
    }
    run();
    return () => {
      cancelled = true;
    };
  }, [steps]);

  const skip = () => {
    skipRef.current = true;
    setStep(steps.length - 1);
    setSkipped(true);
    setSpinning(false);
  };

  const cur = steps[Math.min(step, steps.length - 1)];
  const lockedCells = new Set(cur.coins.map((c) => c.cell));
  const coinAt = {};
  for (const c of cur.coins) coinAt[c.cell] = c.label;
  // Build a 3×5 window of blanks; locked cells show coins via coinAt.
  const win = Array.from({ length: 5 }, () => ['', '', '']);
  const runningTotal = skipped
    ? holdWin.total
    : cur.coins.reduce((n, c) => n + c.amount, 0) + (cur.coins.length === 15 ? holdWin.grand : 0);
  const spinningReels = spinning ? [false, true, true, true, true] : [false, false, false, false, false];

  return (
    <div className="mv-bonus mv-bonus-hw">
      <div className="mv-bonus-head">
        <span className="mv-overlay-title">🪙 LOCKDOWN</span>
        <span className="mv-bonus-sub">
          {cur.isTrigger ? 'Coins locked' : `Respin · ${cur.respinsLeft} left`}
        </span>
      </div>

      <ReelWindow window={win} lockedCells={lockedCells} coinAt={coinAt} spinningReels={spinningReels} />

      <div className="mv-bonus-status">
        <span className="mv-spin-win">{cur.coins.length} coins</span>
        {holdWin.filled && skipped && <span className="mv-grand-call">VAULT FILLED · GRAND +{tokens(holdWin.grand)}!</span>}
      </div>

      <div className="mv-bonus-total">Lockdown total +{tokens(runningTotal)} 🪙</div>

      <div className="mv-bonus-actions">
        {!skipped ? (
          <button className="btn btn-small" onClick={skip}>Skip</button>
        ) : (
          <button className="btn" onClick={() => onDone(holdWin.total)}>Collect +{tokens(holdWin.total)} 🪙</button>
        )}
      </div>
    </div>
  );
}
