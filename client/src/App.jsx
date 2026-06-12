import { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { usePlayer } from './player.jsx';

function WalletBadge() {
  const { balance, claim, connected } = usePlayer();
  const [claiming, setClaiming] = useState(false);
  const [error, setError] = useState('');

  async function onClaim() {
    setClaiming(true);
    setError('');
    try {
      await claim();
    } catch (err) {
      setError(err.message);
      setTimeout(() => setError(''), 3000);
    } finally {
      setClaiming(false);
    }
  }

  return (
    <div className="wallet">
      <span
        className={`dot ${connected ? 'dot-on' : 'dot-off'}`}
        title={connected ? 'Live connection to server' : 'Disconnected'}
      />
      <span className="wallet-balance">
        {balance === null ? '…' : balance.toLocaleString()} 🪙
      </span>
      <button className="btn btn-small" onClick={onClaim} disabled={claiming}>
        Free tokens
      </button>
      {error && <span className="wallet-error">{error}</span>}
    </div>
  );
}

function JoinScreen() {
  const { join } = usePlayer();
  const [name, setName] = useState('');
  const [error, setError] = useState('');

  async function onSubmit(e) {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      await join(name.trim());
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="join-screen">
      <h1>🎰 Friends Casino</h1>
      <p>Fake tokens only. No real money — bragging rights are the currency.</p>
      <form onSubmit={onSubmit} className="join-form">
        <input
          autoFocus
          placeholder="Your name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={30}
        />
        <button className="btn" type="submit">
          Grab 1,000 free tokens
        </button>
      </form>
      {error && <p className="wallet-error">{error}</p>}
    </div>
  );
}

const GAMES = [
  { path: '/poker', label: 'Poker' },
  { path: '/blackjack', label: 'Blackjack' },
  { path: '/slots', label: 'Slots' },
  { path: '/plinko', label: 'Plinko' },
  { path: '/crash', label: 'Crash' },
];

export default function App() {
  const { player, loading } = usePlayer();

  if (loading) return <div className="join-screen">Loading…</div>;
  if (!player) return <JoinScreen />;

  return (
    <div className="app">
      <header className="topbar">
        <NavLink to="/" className="brand">
          🎰 Friends Casino
        </NavLink>
        <nav className="nav">
          {GAMES.map((g) => (
            <NavLink key={g.path} to={g.path}>
              {g.label}
            </NavLink>
          ))}
        </nav>
        <div className="topbar-right">
          <span className="player-name">{player.name}</span>
          <WalletBadge />
        </div>
      </header>
      <main className="content">
        <Outlet />
      </main>
      <footer className="footer">
        Play money only — no real currency, no real gambling.
      </footer>
    </div>
  );
}
