import { Link } from 'react-router-dom';

const GAMES = [
  {
    path: '/slots',
    icon: '🎰',
    title: 'Slots',
    desc: 'Midnight Vault — 3×5, 20 lines. Wilds, free spins, Hold & Win.',
    status: 'Playable',
  },
  {
    path: '/blackjack',
    icon: '🃏',
    title: 'Blackjack',
    desc: 'Hit, stand, double. Blackjack pays 3:2.',
    status: 'Playable',
  },
  {
    path: '/poker',
    icon: '♠️',
    title: "Texas Hold'em",
    desc: 'Multiplayer 6-max table. Blinds 5/10, side pots and all.',
    status: 'Playable',
  },
  {
    path: '/plinko',
    icon: '🔴',
    title: 'Plinko',
    desc: 'Drop the ball, pray for the edges. 26x corners.',
    status: 'Playable',
  },
  {
    path: '/crash',
    icon: '📈',
    title: 'Crash',
    desc: 'Cash out before the multiplier explodes.',
    status: 'Playable',
  },
];

export default function Lobby() {
  return (
    <div>
      <h1>Lobby</h1>
      <p className="muted">Pick a game. Tokens are fake; the trash talk is real.</p>
      <div className="game-grid">
        {GAMES.map((g) => (
          <Link key={g.path} to={g.path} className="game-card">
            <span className="game-icon">{g.icon}</span>
            <h2>{g.title}</h2>
            <p>{g.desc}</p>
            <span
              className={`badge ${g.status === 'Playable' ? 'badge-live' : ''}`}
            >
              {g.status}
            </span>
          </Link>
        ))}
      </div>
    </div>
  );
}
