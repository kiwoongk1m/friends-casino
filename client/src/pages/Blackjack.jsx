import { useState } from 'react';
import { api } from '../api.js';
import { usePlayer } from '../player.jsx';

const QUICK_BETS = [10, 25, 50, 100, 250];
const RED_SUITS = new Set(['♥', '♦']);

function Card({ card }) {
  return (
    <div className={`bj-card ${RED_SUITS.has(card.suit) ? 'bj-card-red' : ''}`}>
      <span className="bj-card-rank">{card.rank}</span>
      <span className="bj-card-suit">{card.suit}</span>
    </div>
  );
}

function HoleCard() {
  return <div className="bj-card bj-card-down">🂠</div>;
}

function Hand({ label, hand, hideHole }) {
  return (
    <div className="bj-hand">
      <div className="bj-hand-label">
        {label}
        <span className="bj-total">
          {hand.soft && hand.total <= 21 ? 'soft ' : ''}
          {hand.total}
          {hideHole ? ' + ?' : ''}
        </span>
      </div>
      <div className="bj-cards">
        {hand.cards.map((c, i) => (
          <Card key={i} card={c} />
        ))}
        {hideHole && <HoleCard />}
      </div>
    </div>
  );
}

function ResultBanner({ hand }) {
  const stake = hand.bet * (hand.doubled ? 2 : 1);
  switch (hand.result) {
    case 'blackjack':
      return (
        <span className="text-win">
          BLACKJACK! Pays 3:2 — +{(hand.payout - stake).toLocaleString()} 🪙
        </span>
      );
    case 'win':
      return (
        <span className="text-win">
          You win{hand.doubled ? ' (doubled)' : ''}! +
          {(hand.payout - stake).toLocaleString()} 🪙
        </span>
      );
    case 'push':
      return <span className="muted">Push — your {stake.toLocaleString()} 🪙 is returned</span>;
    default:
      return (
        <span className="text-lose">
          {hand.player.total > 21 ? 'Bust! ' : ''}
          {hand.dealer.cards.length === 2 && hand.dealer.total === 21 && hand.player.total <= 21
            ? 'Dealer blackjack — '
            : ''}
          Lost {stake.toLocaleString()} 🪙
        </span>
      );
  }
}

export default function Blackjack() {
  const { player, balance, setBalance } = usePlayer();
  const [betInput, setBetInput] = useState('25');
  const [hand, setHand] = useState(null); // server view of the current hand
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(fn) {
    setBusy(true);
    setError('');
    try {
      const res = await fn();
      setHand(res);
      setBalance(res.balance);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function onDeal() {
    const bet = Math.trunc(Number(betInput));
    if (!Number.isFinite(bet) || bet < 1) {
      setError('Enter a bet of at least 1');
      return;
    }
    run(() => api.blackjackDeal(player.id, bet));
  }

  const inHand = hand && hand.phase === 'player';
  const done = hand && hand.phase === 'done';
  const canDouble =
    inHand && hand.canDouble && balance !== null && balance >= hand.bet;

  return (
    <div className="blackjack">
      <h1>🃏 Blackjack</h1>

      <div className="bj-table">
        {hand ? (
          <>
            <Hand label="Dealer" hand={hand.dealer} hideHole={hand.dealer.hidden} />
            <Hand label="You" hand={hand.player} />
          </>
        ) : (
          <p className="muted">Dealer stands on 17 · Blackjack pays 3:2</p>
        )}
      </div>

      <div className="result-line">
        {error && <span className="text-lose">{error}</span>}
        {!error && done && <ResultBanner hand={hand} />}
        {!error && inHand && (
          <span className="muted">
            {hand.doubled ? 'Doubled — one card, no more' : 'Hit, stand, or double?'}
          </span>
        )}
        {!error && !hand && <span className="muted">Place your bet</span>}
      </div>

      {inHand ? (
        <div className="bj-actions">
          <button
            className="btn"
            onClick={() => run(() => api.blackjackAction('hit', player.id))}
            disabled={busy || !hand.canHit}
          >
            Hit
          </button>
          <button
            className="btn"
            onClick={() => run(() => api.blackjackAction('stand', player.id))}
            disabled={busy}
          >
            Stand
          </button>
          <button
            className="btn"
            onClick={() => run(() => api.blackjackAction('double', player.id))}
            disabled={busy || !canDouble}
            title={
              hand.canDouble
                ? `Double your bet to ${hand.bet * 2}, take one card`
                : 'Only on your first two cards'
            }
          >
            Double ({hand.bet * 2})
          </button>
        </div>
      ) : (
        <>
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
              disabled={busy}
            />
            <button className="btn btn-spin" onClick={onDeal} disabled={busy}>
              {busy ? 'Dealing…' : done ? 'Deal again' : 'Deal'}
            </button>
          </div>
          {balance !== null && balance < Math.trunc(Number(betInput)) && (
            <p className="muted">
              Not enough tokens — grab free tokens from the wallet up top.
            </p>
          )}
        </>
      )}
    </div>
  );
}
