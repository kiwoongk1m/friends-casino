import { useRef, useState } from 'react';
import { api } from '../api.js';
import { usePlayer } from '../player.jsx';
import PlinkoBoard from './PlinkoBoard.jsx';

const QUICK_BETS = [10, 25, 50, 100, 250];

export default function Plinko() {
  const { player, balance, setBalance } = usePlayer();
  const [betInput, setBetInput] = useState('25');
  const [error, setError] = useState('');
  const [inFlight, setInFlight] = useState(0); // balls dropped but not yet landed
  const [feed, setFeed] = useState([]); // recent landings, newest first
  const boardRef = useRef(null);
  const feedKey = useRef(0);

  // A ball landed: surface its result. Balance was already credited at drop.
  function onLand(res) {
    setInFlight((n) => Math.max(0, n - 1));
    setFeed((f) => [
      { key: feedKey.current++, multiplier: res.multiplier, payout: res.payout, bet: res.bet },
      ...f.slice(0, 7),
    ]);
  }

  async function onDrop() {
    const bet = Math.trunc(Number(betInput));
    if (!Number.isFinite(bet) || bet < 1) {
      setError('Enter a bet of at least 1');
      return;
    }
    if (balance !== null && balance < bet) {
      setError('Not enough tokens for that drop');
      return;
    }
    setError('');
    try {
      // Each drop is independent — fire away, balls stack up on the board.
      const res = await api.dropPlinko(player.id, bet);
      setBalance(res.balance);
      setInFlight((n) => n + 1);
      boardRef.current?.drop(res);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="plinko">
      <h1>🔴 Plinko</h1>
      <p className="muted">Drop as many balls as you like — pray for the edges.</p>

      <div className="plinko-board">
        <PlinkoBoard ref={boardRef} onLand={onLand} />
      </div>

      <div className="result-line">
        {error ? (
          <span className="text-lose">{error}</span>
        ) : inFlight > 0 ? (
          <span className="muted">{inFlight} ball{inFlight > 1 ? 's' : ''} bouncing…</span>
        ) : (
          <span className="muted">Bigger multipliers live at the edges.</span>
        )}
      </div>

      {feed.length > 0 && (
        <div className="plinko-feed">
          {feed.map((r) => (
            <span
              key={r.key}
              className={`plinko-feed-chip ${r.payout >= r.bet ? 'text-win' : 'text-lose'}`}
            >
              {r.multiplier}x
              {r.payout >= r.bet
                ? ` +${(r.payout - r.bet).toLocaleString()}`
                : ` −${(r.bet - r.payout).toLocaleString()}`}
            </span>
          ))}
        </div>
      )}

      <div className="bet-row">
        {QUICK_BETS.map((b) => (
          <button
            key={b}
            className={`btn btn-small ${Number(betInput) === b ? 'btn-active' : ''}`}
            onClick={() => setBetInput(String(b))}
          >
            {b}
          </button>
        ))}
      </div>

      <div className="crash-bet-form">
        <input
          type="number"
          min="1"
          max="500"
          value={betInput}
          onChange={(e) => setBetInput(e.target.value)}
        />
        <button className="btn btn-spin" onClick={onDrop}>
          Drop ball
        </button>
      </div>
      {balance !== null && balance < Number(betInput) && (
        <p className="muted">
          Not enough tokens — grab free tokens from the wallet up top.
        </p>
      )}
    </div>
  );
}
