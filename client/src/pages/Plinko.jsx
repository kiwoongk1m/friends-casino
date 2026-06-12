import { useState } from 'react';
import { api } from '../api.js';
import { usePlayer } from '../player.jsx';

const QUICK_BETS = [10, 25, 50, 100, 250];

// Must mirror server/src/plinko.js — labels only, the server decides payouts.
const MULTIPLIERS = [26, 10, 4, 1.7, 0.9, 0.7, 0.4, 0.7, 0.9, 1.7, 4, 10, 26];
const ROWS = 12;
const SLOTS = MULTIPLIERS.length;

// Board geometry (px). The board is a classic Galton triangle: peg row r has
// r+1 pegs; x positions are measured in "slot units" (0..12, one per slot).
const CELL = 38; // horizontal distance between adjacent slots/pegs
const ROW_H = 34; // vertical distance between peg rows
const PAD_TOP = 26; // room above the first peg for the ball to start
const BOARD_W = SLOTS * CELL;
const BOARD_H = PAD_TOP + ROWS * ROW_H + 10;
const STEP_MS = 100; // animation time per row

const CENTER = (SLOTS - 1) / 2; // slot units; the drop point

function xPx(units) {
  return units * CELL + CELL / 2;
}

// Slot heat: hot at the edges, cool in the middle (same trick as Crash).
function slotColor(i) {
  const dist = Math.abs(i - CENTER) / CENTER; // 0 center → 1 edge
  const hue = 140 - dist * 140; // green → red
  return `hsl(${hue}, 70%, 58%)`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default function Plinko() {
  const { player, balance, setBalance } = usePlayer();
  const [betInput, setBetInput] = useState('25');
  const [dropping, setDropping] = useState(false);
  const [ball, setBall] = useState(null); // { key, depth, x } in slot units
  const [hitSlot, setHitSlot] = useState(null);
  const [result, setResult] = useState(null); // server response
  const [error, setError] = useState('');

  async function onDrop() {
    const bet = Math.trunc(Number(betInput));
    if (!Number.isFinite(bet) || bet < 1) {
      setError('Enter a bet of at least 1');
      return;
    }
    setDropping(true);
    setError('');
    setResult(null);
    setHitSlot(null);
    try {
      // Server rolls the whole path up front; we just replay it.
      const res = await api.dropPlinko(player.id, bet);
      const key = Date.now(); // fresh element → no transition from the old spot
      setBall({ key, depth: 0, x: CENTER });
      let rights = 0;
      for (let i = 0; i < ROWS; i++) {
        await sleep(STEP_MS);
        rights += res.path[i];
        const depth = i + 1;
        // After d bounces with r rights: x = center + r - d/2  (ends at slot r)
        setBall({ key, depth, x: CENTER + rights - depth / 2 });
      }
      await sleep(STEP_MS + 100);
      setHitSlot(res.slot);
      setResult(res);
      setBalance(res.balance);
    } catch (err) {
      setError(err.message);
      setBall(null);
    } finally {
      setDropping(false);
    }
  }

  // Peg triangle: row r (0..11) has r+1 pegs centred under the drop point.
  const pegs = [];
  for (let r = 0; r < ROWS; r++) {
    for (let j = 0; j <= r; j++) {
      pegs.push({ r, x: CENTER - r / 2 + j });
    }
  }

  return (
    <div className="plinko">
      <h1>🔴 Plinko</h1>

      <div className="plinko-board" style={{ width: BOARD_W, height: BOARD_H }}>
        {pegs.map((p, i) => (
          <span
            key={i}
            className="plinko-peg"
            style={{ left: xPx(p.x), top: PAD_TOP + p.r * ROW_H }}
          />
        ))}
        {ball && (
          <span
            key={ball.key}
            className="plinko-ball"
            style={{
              left: xPx(ball.x),
              top: PAD_TOP + ball.depth * ROW_H - 18,
            }}
          />
        )}
      </div>

      <div className="plinko-slots" style={{ width: BOARD_W }}>
        {MULTIPLIERS.map((m, i) => (
          <div
            key={i}
            className={`plinko-slot ${hitSlot === i ? 'plinko-slot-hit' : ''}`}
            style={{ color: slotColor(i) }}
          >
            {m}x
          </div>
        ))}
      </div>

      <div className="result-line">
        {error && <span className="text-lose">{error}</span>}
        {!error && result && (
          result.payout >= result.bet ? (
            <span className="text-win">
              {result.multiplier}x — +{result.payout.toLocaleString()} 🪙
            </span>
          ) : (
            <span className="text-lose">
              {result.multiplier}x — lost{' '}
              {(result.bet - result.payout).toLocaleString()} 🪙 net
            </span>
          )
        )}
        {!error && !result && !dropping && (
          <span className="muted">Drop a ball — pray for the edges</span>
        )}
        {!error && !result && dropping && <span className="muted">Bouncing…</span>}
      </div>

      <div className="bet-row">
        {QUICK_BETS.map((b) => (
          <button
            key={b}
            className={`btn btn-small ${Number(betInput) === b ? 'btn-active' : ''}`}
            onClick={() => setBetInput(String(b))}
            disabled={dropping}
          >
            {b}
          </button>
        ))}
      </div>

      <div className="crash-bet-form">
        <input
          type="number"
          min="1"
          max="1000"
          value={betInput}
          onChange={(e) => setBetInput(e.target.value)}
          disabled={dropping}
        />
        <button className="btn btn-spin" onClick={onDrop} disabled={dropping}>
          {dropping ? 'Dropping…' : 'Drop ball'}
        </button>
      </div>
      {balance !== null && !dropping && balance < Number(betInput) && (
        <p className="muted">
          Not enough tokens — grab free tokens from the wallet up top.
        </p>
      )}
    </div>
  );
}
