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
    const shown = animating ? cards.slice(0, revealCount) : cards;
    const v = handValue(shown);
    label =
      shown.length === 2 && v.total === 21
        ? 'Blackjack!'
        : `${v.soft && v.total <= 21 ? 'soft ' : ''}${v.total}`;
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

// One of the player's (possibly several) hands.
function PlayerHand({ hand, label, showResult, isOnlyHand }) {
  const stake = hand.bet * (hand.doubled ? 2 : 1);
  // A natural blackjack is a two-card 21 on an unsplit hand.
  const blackjack = isOnlyHand && hand.cards.length === 2 && hand.total === 21;
  const cls = ['bj-hand'];
  if (hand.active) cls.push('bj-hand-active');
  if (showResult && hand.result) {
    cls.push(hand.result === 'lose' ? 'bj-hand-lost' : 'bj-hand-won');
  }
  return (
    <div className={cls.join(' ')}>
      <div className="bj-hand-label">
        {label}
        <span className="bj-total">
          {blackjack
            ? 'Blackjack!'
            : `${hand.soft && hand.total <= 21 ? 'soft ' : ''}${hand.total}${hand.total > 21 ? ' bust' : ''}`}
        </span>
        {hand.doubled && <span className="bj-hand-bet">doubled · {stake} 🪙</span>}
      </div>
      <div className="bj-cards">
        {hand.cards.map((c) => (
          <Card key={`${c.rank}${c.suit}`} card={c} />
        ))}
      </div>
      {showResult && hand.result && (
        <div className={`bj-hand-result ${handResultClass(hand.result)}`}>
          {handResultText(hand, stake)}
        </div>
      )}
    </div>
  );
}

function handResultClass(result) {
  if (result === 'win' || result === 'blackjack') return 'text-win';
  if (result === 'push') return 'muted';
  return 'text-lose';
}

function handResultText(hand, stake) {
  if (hand.result === 'blackjack') return `Blackjack +${(hand.payout - stake).toLocaleString()}`;
  if (hand.result === 'win') return `Won +${(hand.payout - stake).toLocaleString()}`;
  if (hand.result === 'push') return 'Push';
  return hand.total > 21 ? `Bust −${stake.toLocaleString()}` : `Lost −${stake.toLocaleString()}`;
}

// Headline summary across all the player's hands.
function Outcome({ hand }) {
  const hands = hand.hands;
  if (hands.length === 1) {
    const h = hands[0];
    const stake = h.bet * (h.doubled ? 2 : 1);
    if (h.result === 'blackjack')
      return <span className="text-win">Blackjack! Pays 3:2 — +{(h.payout - stake).toLocaleString()} 🪙</span>;
    if (h.result === 'win')
      return <span className="text-win">You win{h.doubled ? ' (doubled)' : ''}! +{(h.payout - stake).toLocaleString()} 🪙</span>;
    if (h.result === 'push')
      return <span className="muted">Push — your {stake.toLocaleString()} 🪙 is returned</span>;
    return <span className="text-lose">{h.total > 21 ? 'Bust! ' : ''}Lost {stake.toLocaleString()} 🪙</span>;
  }
  const wagered = hands.reduce((t, h) => t + h.bet * (h.doubled ? 2 : 1), 0);
  const net = hand.payout - wagered;
  const wins = hands.filter((h) => h.result === 'win' || h.result === 'blackjack').length;
  if (net > 0)
    return <span className="text-win">{wins}/{hands.length} hands won — +{net.toLocaleString()} 🪙 net</span>;
  if (net < 0)
    return <span className="text-lose">Down {(-net).toLocaleString()} 🪙 across {hands.length} hands</span>;
  return <span className="muted">Even across {hands.length} hands</span>;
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

  // Rehydrate a hand the server still holds after a page reload, so a mid-hand
  // refresh resumes where it left off instead of stranding the debited bet.
  useEffect(() => {
    if (!player) return;
    let alive = true;
    api
      .blackjackState(player.id)
      .then((st) => {
        if (alive && st && st.phase === 'player') {
          setHand(st);
          setBalance(st.balance);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [player?.id]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const canSplit =
    inHand && hand.canSplit && balance !== null && balance >= hand.bet;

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
            <div className={`bj-player-hands ${hand.hands.length > 1 ? 'bj-multi' : ''}`}>
              {hand.hands.map((h, i) => (
                <PlayerHand
                  key={i}
                  hand={h}
                  label={hand.hands.length > 1 ? `Hand ${i + 1}` : 'You'}
                  showResult={done}
                  isOnlyHand={hand.hands.length === 1}
                />
              ))}
            </div>
          </>
        ) : (
          <p className="muted">Dealer stands on 17 · Blackjack pays 3:2</p>
        )}
      </div>

      <div className="result-line">
        {error && <span className="text-lose">{error}</span>}
        {!error && animating && <span className="muted">Dealer draws…</span>}
        {!error && done && <Outcome hand={hand} />}
        {!error && inHand && (
          <span className="muted">
            {hand.hands.length > 1
              ? `Playing hand ${hand.active + 1} of ${hand.hands.length}`
              : 'Hit, stand, double, or split?'}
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
          {hand.canSplit && (
            <button
              className="btn"
              onClick={() => act(() => api.blackjackAction('split', player.id))}
              disabled={busy || !canSplit}
              title={`Split your pair into two hands — adds a ${hand.bet} bet`}
            >
              Split ({hand.bet})
            </button>
          )}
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
