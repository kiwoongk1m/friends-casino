import { useState } from 'react';
import { api } from '../api.js';
import { usePlayer } from '../player.jsx';

const BETS = [10, 25, 50, 100, 250];
const SPIN_MS = 700;

export default function Slots() {
  const { player, balance, setBalance } = usePlayer();
  const [bet, setBet] = useState(25);
  const [reels, setReels] = useState(['❔', '❔', '❔']);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState(null); // { payout, multiplier, bet }
  const [error, setError] = useState('');

  async function onSpin() {
    setSpinning(true);
    setError('');
    setResult(null);
    const spinAnim = setInterval(() => {
      setReels([rand(), rand(), rand()]);
    }, 80);
    try {
      const [res] = await Promise.all([
        api.spinSlots(player.id, bet),
        new Promise((r) => setTimeout(r, SPIN_MS)), // minimum spin time
      ]);
      clearInterval(spinAnim);
      setReels(res.reels);
      setBalance(res.balance);
      setResult(res);
    } catch (err) {
      clearInterval(spinAnim);
      setReels(['❔', '❔', '❔']);
      setError(err.message);
    } finally {
      setSpinning(false);
    }
  }

  const canSpin = !spinning && balance !== null && balance >= bet;

  return (
    <div className="slots">
      <h1>🎰 Slots</h1>
      <div className="reels">
        {reels.map((s, i) => (
          <div key={i} className={`reel ${spinning ? 'reel-spinning' : ''}`}>
            {s}
          </div>
        ))}
      </div>

      <div className="result-line">
        {result &&
          (result.payout > 0 ? (
            <span className="text-win">
              WIN! {result.multiplier}x — +{result.payout.toLocaleString()} 🪙
            </span>
          ) : (
            <span className="text-lose">No luck — lost {result.bet} 🪙</span>
          ))}
        {error && <span className="text-lose">{error}</span>}
        {!result && !error && <span className="muted">Place your bet</span>}
      </div>

      <div className="bet-row">
        {BETS.map((b) => (
          <button
            key={b}
            className={`btn btn-small ${bet === b ? 'btn-active' : ''}`}
            onClick={() => setBet(b)}
            disabled={spinning}
          >
            {b}
          </button>
        ))}
      </div>

      <button className="btn btn-spin" onClick={onSpin} disabled={!canSpin}>
        {spinning ? 'Spinning…' : `Spin for ${bet} 🪙`}
      </button>
      {balance !== null && balance < bet && !spinning && (
        <p className="muted">
          Not enough tokens — grab free tokens from the wallet up top.
        </p>
      )}

      <details className="paytable">
        <summary>Paytable</summary>
        <table>
          <tbody>
            <tr><td>7️⃣ 7️⃣ 7️⃣</td><td>150x</td></tr>
            <tr><td>💎 💎 💎</td><td>50x</td></tr>
            <tr><td>⭐ ⭐ ⭐</td><td>20x</td></tr>
            <tr><td>🔔 🔔 🔔</td><td>12x</td></tr>
            <tr><td>🍋 🍋 🍋</td><td>8x</td></tr>
            <tr><td>🍒 🍒 🍒</td><td>5x</td></tr>
            <tr><td>🍒 🍒 (any two)</td><td>2x</td></tr>
          </tbody>
        </table>
      </details>
    </div>
  );
}

const SYMBOLS = ['🍒', '🍋', '🔔', '⭐', '💎', '7️⃣'];
function rand() {
  return SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];
}
