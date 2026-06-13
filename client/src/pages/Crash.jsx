import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { usePlayer } from '../player.jsx';
import CrashRocket from './CrashRocket.jsx';
import * as sound from '../sound.js';

const QUICK_BETS = [10, 25, 50, 100, 250];

// Heat shift: green at 1x, drifting through gold to red as it climbs.
function multColor(m) {
  const hue = Math.max(0, 140 - (m - 1) * 30);
  return `hsl(${hue}, 75%, 62%)`;
}

export default function Crash() {
  const { player, balance, setBalance, socket } = usePlayer();
  const [game, setGame] = useState(null); // latest server snapshot
  const [multiplier, setMultiplier] = useState(1);
  const [countdown, setCountdown] = useState(0); // ms left in betting/intermission
  const [betInput, setBetInput] = useState('25');
  const [autoInput, setAutoInput] = useState(''); // optional auto cash-out target
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastResult, setLastResult] = useState(null); // { type: 'win'|'lose', ... }
  const [soundOn, setSoundOn] = useState(false);

  // The AudioContext can only start from a user gesture (this toggle click).
  async function toggleSound() {
    if (soundOn) {
      sound.disable();
      setSoundOn(false);
    } else {
      const ok = await sound.enable();
      setSoundOn(ok);
    }
  }

  // Subscribe to the shared round; server is the only source of truth.
  useEffect(() => {
    if (!socket || !player) return;
    const onState = (s) => {
      setGame({ ...s, endsAt: s.phaseEndsIn == null ? null : Date.now() + s.phaseEndsIn });
      setMultiplier(s.multiplier);
      if (s.phase === 'crashed') {
        const mine = s.bets.find((b) => b.playerId === player.id);
        if (mine) {
          setLastResult(
            mine.cashedOut !== null
              ? { type: 'win', payout: mine.payout, multiplier: mine.cashedOut }
              : { type: 'lose', amount: mine.amount, crashPoint: s.crashPoint },
          );
        }
      }
    };
    const onTick = ({ multiplier }) => setMultiplier(multiplier);
    socket.on('crash:state', onState);
    socket.on('crash:tick', onTick);
    socket.emit('crash:subscribe');
    return () => {
      socket.off('crash:state', onState);
      socket.off('crash:tick', onTick);
    };
  }, [socket, player?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Local countdown render for betting / intermission phases.
  useEffect(() => {
    if (!game || game.endsAt == null) return;
    const update = () => setCountdown(Math.max(0, game.endsAt - Date.now()));
    update();
    const t = setInterval(update, 100);
    return () => clearInterval(t);
  }, [game]);

  if (!game) {
    return (
      <div className="crash">
        <h1>📈 Crash</h1>
        <p className="muted">Connecting to the round…</p>
      </div>
    );
  }

  const myBet = game.bets.find((b) => b.playerId === player.id);
  const riding = myBet && myBet.cashedOut === null;
  const potential = riding ? Math.floor(myBet.amount * multiplier) : 0;

  async function onPlaceBet() {
    const amount = Math.trunc(Number(betInput));
    if (!Number.isFinite(amount) || amount < 1) {
      setError('Enter a bet of at least 1');
      return;
    }
    let auto = null;
    if (autoInput.trim() !== '') {
      auto = Number(autoInput);
      if (!Number.isFinite(auto) || auto <= 1) {
        setError('Auto cash out must be greater than 1.00');
        return;
      }
    }
    setBusy(true);
    setError('');
    setLastResult(null);
    try {
      const { balance } = await api.crashBet(player.id, amount, auto);
      setBalance(balance);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function onCashOut() {
    setBusy(true);
    setError('');
    try {
      const { balance, payout, multiplier } = await api.crashCashout(player.id);
      setBalance(balance);
      setLastResult({ type: 'win', payout, multiplier });
      if (soundOn) sound.cashChime();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="crash">
      <h1>📈 Crash</h1>

      <div className="crash-history">
        <span className="muted">Last rounds:</span>
        {game.history.length === 0 && <span className="muted">—</span>}
        {game.history.map((cp, i) => (
          <span key={i} className={`crash-chip ${cp >= 2 ? 'crash-chip-hi' : 'crash-chip-lo'}`}>
            {cp.toFixed(2)}x
          </span>
        ))}
      </div>

      <div className="crash-display">
        <CrashRocket
          phase={game.phase}
          multiplier={multiplier}
          crashPoint={game.phase === 'crashed' ? game.crashPoint : null}
          soundOn={soundOn}
        />
        <button
          className="crash-sound-toggle"
          onClick={toggleSound}
          title={soundOn ? 'Mute sound' : 'Enable sound'}
          aria-label={soundOn ? 'Mute sound' : 'Enable sound'}
        >
          {soundOn ? '🔊' : '🔇'}
        </button>
        <div className="crash-overlay">
          {game.phase === 'betting' && (
            <>
              <div className="crash-phase">Place your bets</div>
              <div className="crash-mult crash-countdown">{(countdown / 1000).toFixed(1)}s</div>
              {myBet && (
                <div className="text-win">
                  Bet locked in: {myBet.amount} 🪙
                  {myBet.auto != null && ` (auto @ ${myBet.auto.toFixed(2)}x)`} — get ready!
                </div>
              )}
            </>
          )}
          {game.phase === 'running' && (
            <div className="crash-mult" style={{ color: multColor(multiplier) }}>
              {multiplier.toFixed(2)}x
            </div>
          )}
          {game.phase === 'crashed' && (
            <>
              <div className="crash-mult crash-busted">💥 {game.crashPoint.toFixed(2)}x</div>
              <div className="crash-phase text-lose">CRASHED</div>
            </>
          )}
        </div>
      </div>

      <div className="result-line">
        {error && <span className="text-lose">{error}</span>}
        {!error && lastResult?.type === 'win' && (
          <span className="text-win">
            Cashed out at {lastResult.multiplier.toFixed(2)}x — +{lastResult.payout.toLocaleString()} 🪙
          </span>
        )}
        {!error && lastResult?.type === 'lose' && (
          <span className="text-lose">
            Crashed at {lastResult.crashPoint.toFixed(2)}x — lost {lastResult.amount} 🪙
          </span>
        )}
      </div>

      {riding && game.phase === 'running' ? (
        <button className="btn btn-cashout" onClick={onCashOut} disabled={busy}>
          Cash out {potential.toLocaleString()} 🪙
        </button>
      ) : (
        <div className="crash-bet-controls">
          <div className="bet-row">
            {QUICK_BETS.map((b) => (
              <button
                key={b}
                className={`btn btn-small ${Number(betInput) === b ? 'btn-active' : ''}`}
                onClick={() => setBetInput(String(b))}
                disabled={busy}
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
              disabled={busy || game.phase !== 'betting' || !!myBet}
            />
            <label className="crash-auto">
              <span className="muted">auto @</span>
              <input
                type="number"
                min="1.01"
                step="0.01"
                placeholder="2.00x"
                value={autoInput}
                onChange={(e) => setAutoInput(e.target.value)}
                disabled={busy || game.phase !== 'betting' || !!myBet}
              />
            </label>
            <button
              className="btn btn-spin"
              onClick={onPlaceBet}
              disabled={busy || game.phase !== 'betting' || !!myBet}
            >
              {myBet
                ? riding
                  ? 'Waiting for liftoff…'
                  : 'Cashed out ✅'
                : game.phase === 'betting'
                  ? `Place bet`
                  : 'Next round soon…'}
            </button>
          </div>
          {balance !== null && game.phase === 'betting' && !myBet && balance < Number(betInput) && (
            <p className="muted">Not enough tokens — grab free tokens from the wallet up top.</p>
          )}
        </div>
      )}

      <div className="crash-bets">
        <h3>This round</h3>
        {game.bets.length === 0 ? (
          <p className="muted">No bets yet — be the first in.</p>
        ) : (
          <table>
            <tbody>
              {game.bets.map((b) => (
                <tr key={b.playerId}>
                  <td>
                    {b.name}
                    {b.playerId === player.id && <span className="muted"> (you)</span>}
                  </td>
                  <td>
                    {b.amount.toLocaleString()} 🪙
                    {b.auto != null && (
                      <span className="muted"> · auto @ {b.auto.toFixed(2)}x</span>
                    )}
                  </td>
                  <td>
                    {b.cashedOut !== null ? (
                      <span className="text-win">
                        ✅ {b.cashedOut.toFixed(2)}x → +{b.payout.toLocaleString()}
                      </span>
                    ) : game.phase === 'crashed' ? (
                      <span className="text-lose">💥 busted</span>
                    ) : game.phase === 'running' ? (
                      <span className="muted">riding…</span>
                    ) : (
                      <span className="muted">ready</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
