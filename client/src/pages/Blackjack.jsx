import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { usePlayer } from '../player.jsx';

const QUICK_BETS = [10, 25, 50, 100, 250];
const RED_SUITS = new Set(['♥', '♦']);
const REVEAL_MS = 650; // delay between each dealer card during the draw-out
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Blackjack value of a partial hand, so the dealer total can tick up card by
// card during the reveal (the server only sends the final total).
function handValue(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    if (c.rank === 'A') {
      aces++;
      total += 11;
    } else if (c.rank === 'K' || c.rank === 'Q' || c.rank === 'J' || c.rank === '10') {
      total += 10;
    } else {
      total += Number(c.rank);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return { total, soft: aces > 0 };
}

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

// The dealer's hole card: shows its back, then rotates horizontally to reveal
// the face. It stays mounted through the reveal so it flips in place rather
// than vanishing. `front` may be null until the face is known (done phase).
function FlipCard({ front, flipped }) {
  return (
    <div className="bj-flip">
      <div className={`bj-flip-inner ${flipped ? 'bj-flip-on' : ''}`}>
        <div className="bj-flip-face bj-flip-back bj-card bj-card-down">🂠</div>
        <div
          className={`bj-flip-face bj-flip-front bj-card ${front && RED_SUITS.has(front.suit) ? 'bj-card-red' : ''}`}
        >
          {front && (
            <>
              <span className="bj-card-rank">{front.rank}</span>
              <span className="bj-card-suit">{front.suit}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// Dealer hand with hole-card flip + staggered draw. `revealCount` is null at
// rest (show everything), otherwise the number of cards revealed so far.
function DealerHand({ dealer, phase, revealCount, dealSeq }) {
  const animating = revealCount !== null;
  const cards = dealer.cards;
  const up = cards[0];
  const holeFront = phase === 'done' ? cards[1] : null; // known only once resolved
  const holeFlipped = phase === 'done' && (!animating || revealCount >= 2);

  const draws = [];
  for (let i = 2; i < cards.length; i++) {
    if (!animating || i < revealCount) draws.push(i);
  }

  let label;
  if (phase === 'player') {
    label = `${dealer.soft && dealer.total <= 21 ? 'soft ' : ''}${dealer.total} + ?`;
  } else if (animating && revealCount < 2) {
    label = `${handValue(cards.slice(0, 1)).total} + ?`; // hole not flipped yet
  } else {
    const v = handValue(animating ? cards.slice(0, revealCount) : cards);
    label = `${v.soft && v.total <= 21 ? 'soft ' : ''}${v.total}`;
  }

  return (
    <div className="bj-hand">
      <div className="bj-hand-label">
        Dealer <span className="bj-total">{label}</span>
      </div>
      <div className="bj-cards">
        {up && <Card key={`up-${dealSeq}`} card={up} />}
        <FlipCard key={`hole-${dealSeq}`} front={holeFront} flipped={holeFlipped} />
        {draws.map((i) => (
          <Card key={`d${i}-${dealSeq}`} card={cards[i]} />
        ))}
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
  const [revealCount, setRevealCount] = useState(null); // dealer cards shown while drawing
  const [dealSeq, setDealSeq] = useState(0); // bumps each deal so the flip card remounts
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const runId = useRef(0);

  // Invalidate any in-flight reveal loop on unmount.
  useEffect(() => () => void (runId.current += 1), []);

  async function act(fn) {
    setBusy(true);
    setError('');
    // How many dealer cards were already face-up before this action.
    const prevUp = hand && hand.phase === 'player' ? hand.dealer.cards.length : 0;
    try {
      const res = await fn();
      setBalance(res.balance);
      const full = res.dealer?.cards.length ?? 0;
      // Only animate when coming from the player's turn (a real face-down hole
      // was on the table). A dealt blackjack just resolves face-up.
      if (res.phase === 'done' && prevUp >= 1 && full > prevUp) {
        // Deal the dealer's remaining cards out one at a time.
        const id = ++runId.current;
        setHand(res);
        setRevealCount(prevUp);
        for (let n = prevUp + 1; n <= full; n++) {
          await sleep(REVEAL_MS);
          if (runId.current !== id) return;
          setRevealCount(n);
        }
        await sleep(REVEAL_MS);
        if (runId.current !== id) return;
        setRevealCount(null); // reveal finished → show the result
      } else {
        runId.current += 1;
        setHand(res);
        setRevealCount(null);
      }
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
    setDealSeq((s) => s + 1); // fresh hand → remount the hole flip card face-down
    act(() => api.blackjackDeal(player.id, bet));
  }

  const animating = revealCount !== null;
  const inHand = hand && hand.phase === 'player' && !animating;
  const done = hand && hand.phase === 'done' && !animating;
  const canDouble =
    inHand && hand.canDouble && balance !== null && balance >= hand.bet;

  return (
    <div className="blackjack">
      <h1>🃏 Blackjack</h1>

      <div className="bj-table">
        {hand ? (
          <>
            <DealerHand
              dealer={hand.dealer}
              phase={hand.phase}
              revealCount={revealCount}
              dealSeq={dealSeq}
            />
            <Hand label="You" hand={hand.player} />
          </>
        ) : (
          <p className="muted">Dealer stands on 17 · Blackjack pays 3:2</p>
        )}
      </div>

      <div className="result-line">
        {error && <span className="text-lose">{error}</span>}
        {!error && animating && <span className="muted">Dealer draws…</span>}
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
            onClick={() => act(() => api.blackjackAction('hit', player.id))}
            disabled={busy || !hand.canHit}
          >
            Hit
          </button>
          <button
            className="btn"
            onClick={() => act(() => api.blackjackAction('stand', player.id))}
            disabled={busy}
          >
            Stand
          </button>
          <button
            className="btn"
            onClick={() => act(() => api.blackjackAction('double', player.id))}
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
