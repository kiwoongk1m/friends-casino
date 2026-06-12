import { randomInt } from 'node:crypto';
import { getPlayer, applyTransaction } from './db.js';

// Heads-up blackjack vs the dealer. Lean ruleset:
//   - fresh single 52-card deck per hand, crypto-shuffled
//   - hit / stand / double down (first two cards only, one card then auto-stand)
//   - dealer stands on ALL 17s (including soft 17)
//   - blackjack (ace + ten on the first two cards) pays 3:2, floored to ints
//   - push returns the stake
// Future work: splits, insurance, surrender, multi-deck shoe.

function gameError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.expose = true; // sendError turns this into a 400 with the message
  return err;
}

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function freshDeck() {
  const deck = [];
  for (const suit of SUITS) for (const rank of RANKS) deck.push({ rank, suit });
  // Fisher–Yates with crypto RNG.
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

/** Best total counting aces as 11 where possible. soft = an ace counts as 11. */
export function handValue(cards) {
  let total = 0;
  let aces = 0;
  for (const { rank } of cards) {
    if (rank === 'A') {
      aces++;
      total += 11;
    } else if (rank === 'J' || rank === 'Q' || rank === 'K') {
      total += 10;
    } else {
      total += Number(rank);
    }
  }
  while (total > 21 && aces > 0) {
    total -= 10;
    aces--;
  }
  return { total, soft: aces > 0 };
}

const isBlackjack = (cards) => cards.length === 2 && handValue(cards).total === 21;

// In-memory sessions, one hand per player. No DB persistence: an abandoned
// hand simply stays debited (acceptable for the prototype).
const sessions = new Map();

/** What the client is allowed to see. Hole card stays hidden until 'done'. */
function view(session, balance) {
  const playerHand = handValue(session.player);
  const base = {
    phase: session.phase, // 'player' | 'done'
    bet: session.bet, // per-unit bet; total stake = bet * (doubled ? 2 : 1)
    doubled: session.doubled,
    player: { cards: session.player, ...playerHand },
    canHit: session.phase === 'player',
    canDouble:
      session.phase === 'player' && session.player.length === 2 && !session.doubled,
    balance,
  };
  if (session.phase === 'done') {
    return {
      ...base,
      dealer: { cards: session.dealer, ...handValue(session.dealer) },
      result: session.result, // 'blackjack' | 'win' | 'push' | 'lose'
      payout: session.payout, // gross tokens credited (0 on a loss)
    };
  }
  // In flight: only the upcard exists as far as the client knows.
  const upcard = session.dealer[0];
  return { ...base, dealer: { cards: [upcard], ...handValue([upcard]), hidden: true } };
}

/** Dealer draws to 17+ (stands on all 17s), then the hand is settled. */
function dealerPlayAndSettle(playerId, session) {
  while (handValue(session.dealer).total < 17) {
    session.dealer.push(session.deck.pop());
  }
  const stake = session.bet * (session.doubled ? 2 : 1);
  const playerTotal = handValue(session.player).total;
  const dealerTotal = handValue(session.dealer).total;
  if (dealerTotal > 21 || playerTotal > dealerTotal) {
    return finish(playerId, session, 'win', stake * 2); // stake back + 1:1
  }
  if (playerTotal === dealerTotal) {
    return finish(playerId, session, 'push', stake); // stake back
  }
  return finish(playerId, session, 'lose', 0);
}

/** Mark the hand over, credit any payout, return the final view. */
function finish(playerId, session, result, payout) {
  session.phase = 'done';
  session.result = result;
  session.payout = payout;
  let balance;
  if (payout > 0) {
    balance = applyTransaction(playerId, payout, 'payout', 'blackjack');
  } else {
    balance = getPlayer(playerId).balance;
  }
  return view(session, balance);
}

function activeSession(playerId) {
  const session = sessions.get(playerId);
  if (!session || session.phase === 'done') {
    throw gameError('NO_HAND', 'No hand in progress — deal first');
  }
  return session;
}

export function deal(playerId, bet) {
  const existing = sessions.get(playerId);
  if (existing && existing.phase !== 'done') {
    throw gameError('HAND_IN_PROGRESS', 'Finish your current hand first');
  }
  const player = getPlayer(playerId);
  if (!player) throw gameError('NOT_FOUND', 'Player not found');

  // Debit the bet — overdraft check happens atomically here.
  const balance = applyTransaction(playerId, -bet, 'bet', 'blackjack');

  const deck = freshDeck();
  const session = {
    bet,
    deck,
    player: [deck.pop(), deck.pop()],
    dealer: [deck.pop(), deck.pop()],
    doubled: false,
    phase: 'player',
    result: null,
    payout: 0,
  };
  sessions.set(playerId, session);

  const playerBJ = isBlackjack(session.player);
  const dealerBJ = isBlackjack(session.dealer);
  if (playerBJ && dealerBJ) return finish(playerId, session, 'push', bet);
  if (playerBJ) return finish(playerId, session, 'blackjack', bet + Math.floor(bet * 1.5));
  if (dealerBJ) return finish(playerId, session, 'lose', 0);

  return view(session, balance);
}

export function hit(playerId) {
  const session = activeSession(playerId);
  session.player.push(session.deck.pop());
  const { total } = handValue(session.player);
  if (total > 21) return finish(playerId, session, 'lose', 0);
  if (total === 21) return dealerPlayAndSettle(playerId, session); // auto-stand
  return view(session, getPlayer(playerId).balance);
}

export function stand(playerId) {
  const session = activeSession(playerId);
  return dealerPlayAndSettle(playerId, session);
}

export function double(playerId) {
  const session = activeSession(playerId);
  if (session.player.length !== 2 || session.doubled) {
    throw gameError('NO_DOUBLE', 'Double down is only allowed on your first two cards');
  }
  // Debit the second stake first — throws on overdraft, hand stays live.
  applyTransaction(playerId, -session.bet, 'bet', 'blackjack');
  session.doubled = true;
  session.player.push(session.deck.pop()); // exactly one card…
  if (handValue(session.player).total > 21) return finish(playerId, session, 'lose', 0);
  return dealerPlayAndSettle(playerId, session); // …then forced stand
}
