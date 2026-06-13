import { randomInt } from 'node:crypto';
import { getPlayer, applyTransaction } from './db.js';

// Heads-up blackjack vs the dealer. Lean ruleset:
//   - fresh single 52-card deck per hand, crypto-shuffled
//   - hit / stand / double down (first two cards only, one card then auto-stand)
//   - split a matching-rank pair into separate hands (aces included), each
//     played out normally; resplit up to 4 hands, double-after-split allowed
//   - dealer stands on ALL 17s (including soft 17)
//   - blackjack (ace + ten on the first two cards) pays 3:2, floored to ints;
//     a 21 made after a split is an ordinary 21 (pays 1:1)
//   - push returns the stake
// Future work: insurance, surrender, multi-deck shoe.

const MAX_HANDS = 4;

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
const stakeOf = (hand) => hand.bet * (hand.doubled ? 2 : 1);

// In-memory sessions, one round (possibly several hands) per player. No DB
// persistence: an abandoned round simply stays debited (fine for the prototype).
const sessions = new Map();

function newHand(cards, bet) {
  return { cards, bet, doubled: false, done: false, result: null, payout: 0 };
}

/** What the client is allowed to see. Hole card stays hidden until 'done'. */
function view(session, balance) {
  const phase = session.phase; // 'player' | 'done'
  const hands = session.hands.map((h, i) => {
    const v = handValue(h.cards);
    return {
      cards: h.cards,
      total: v.total,
      soft: v.soft,
      bet: h.bet,
      doubled: h.doubled,
      done: h.done,
      active: phase === 'player' && i === session.active,
      result: phase === 'done' ? h.result : null,
      payout: phase === 'done' ? h.payout : 0,
    };
  });
  const base = { phase, bet: session.bet, active: session.active, hands, balance };

  if (phase === 'player') {
    const cur = session.hands[session.active];
    base.canHit = true; // the active hand is always still playable
    base.canDouble = cur.cards.length === 2 && !cur.doubled;
    base.canSplit =
      cur.cards.length === 2 &&
      cur.cards[0].rank === cur.cards[1].rank &&
      session.hands.length < MAX_HANDS;
    const up = session.dealer[0];
    base.dealer = { cards: [up], ...handValue([up]), hidden: true };
    return base;
  }
  base.dealer = { cards: session.dealer, ...handValue(session.dealer) };
  base.result = session.result; // overall headline: blackjack|win|push|lose
  base.payout = session.totalPayout; // total credited across all hands
  return base;
}

/** Credit the summed payout once, mark the round done, return the final view. */
function finishRound(playerId, session) {
  session.phase = 'done';
  session.totalPayout = session.hands.reduce((t, h) => t + h.payout, 0);
  const balance =
    session.totalPayout > 0
      ? applyTransaction(playerId, session.totalPayout, 'payout', 'blackjack')
      : getPlayer(playerId).balance;
  session.result = summarize(session.hands);
  return view(session, balance);
}

function summarize(hands) {
  if (hands.length === 1) return hands[0].result;
  const net = hands.reduce((t, h) => t + h.payout - stakeOf(h), 0);
  return net > 0 ? 'win' : net < 0 ? 'lose' : 'push';
}

/** Dealer draws to 17+ (unless every player hand busted), then settle each. */
function settleAll(playerId, session) {
  const anyAlive = session.hands.some((h) => handValue(h.cards).total <= 21);
  if (anyAlive) {
    while (handValue(session.dealer).total < 17) session.dealer.push(session.deck.pop());
  }
  const dealerTotal = handValue(session.dealer).total;
  const dealerBust = dealerTotal > 21;
  for (const h of session.hands) {
    const t = handValue(h.cards).total;
    const stake = stakeOf(h);
    if (t > 21) {
      h.result = 'lose';
      h.payout = 0;
    } else if (dealerBust || t > dealerTotal) {
      h.result = 'win';
      h.payout = stake * 2; // stake back + 1:1
    } else if (t === dealerTotal) {
      h.result = 'push';
      h.payout = stake; // stake back
    } else {
      h.result = 'lose';
      h.payout = 0;
    }
  }
  return finishRound(playerId, session);
}

/** Move to the next unfinished hand, or settle the round if none remain. */
function advance(playerId, session) {
  for (let i = session.active + 1; i < session.hands.length; i++) {
    if (!session.hands[i].done) {
      session.active = i;
      return view(session, getPlayer(playerId).balance);
    }
  }
  return settleAll(playerId, session);
}

function activeSession(playerId) {
  const session = sessions.get(playerId);
  if (!session || session.phase === 'done') {
    throw gameError('NO_HAND', 'No hand in progress — deal first');
  }
  return session;
}

/**
 * Current hand state for a player, so a client that reloaded mid-hand can
 * rehydrate (the session lives only in server memory). Returns the same view
 * as the action routes, or { phase: 'idle' } when there's no session.
 */
export function getState(playerId) {
  const session = sessions.get(playerId);
  if (!session) return { phase: 'idle' };
  return view(session, getPlayer(playerId)?.balance ?? 0);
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
    dealer: [deck.pop(), deck.pop()],
    hands: [newHand([deck.pop(), deck.pop()], bet)],
    active: 0,
    phase: 'player',
    result: null,
    totalPayout: 0,
  };
  sessions.set(playerId, session);

  const hand0 = session.hands[0];
  const playerBJ = isBlackjack(hand0.cards);
  const dealerBJ = isBlackjack(session.dealer);
  if (playerBJ || dealerBJ) {
    hand0.done = true;
    if (playerBJ && dealerBJ) {
      hand0.result = 'push';
      hand0.payout = bet;
    } else if (playerBJ) {
      hand0.result = 'blackjack';
      hand0.payout = bet + Math.floor(bet * 1.5);
    } else {
      hand0.result = 'lose';
      hand0.payout = 0;
    }
    return finishRound(playerId, session);
  }
  return view(session, balance);
}

export function hit(playerId) {
  const session = activeSession(playerId);
  const h = session.hands[session.active];
  h.cards.push(session.deck.pop());
  if (handValue(h.cards).total >= 21) {
    h.done = true; // bust or 21 → stand and move on
    return advance(playerId, session);
  }
  return view(session, getPlayer(playerId).balance);
}

export function stand(playerId) {
  const session = activeSession(playerId);
  session.hands[session.active].done = true;
  return advance(playerId, session);
}

export function double(playerId) {
  const session = activeSession(playerId);
  const h = session.hands[session.active];
  if (h.cards.length !== 2 || h.doubled) {
    throw gameError('NO_DOUBLE', 'Double down is only allowed on your first two cards');
  }
  // Debit the extra stake first — throws on overdraft, hand stays live.
  applyTransaction(playerId, -h.bet, 'bet', 'blackjack');
  h.doubled = true;
  h.cards.push(session.deck.pop()); // exactly one card…
  h.done = true; // …then forced stand
  return advance(playerId, session);
}

export function split(playerId) {
  const session = activeSession(playerId);
  const h = session.hands[session.active];
  if (h.cards.length !== 2 || h.cards[0].rank !== h.cards[1].rank) {
    throw gameError('NO_SPLIT', 'You can only split a matching pair');
  }
  if (session.hands.length >= MAX_HANDS) {
    throw gameError('NO_SPLIT', `You can have at most ${MAX_HANDS} hands`);
  }
  // Each split costs another bet — throws on overdraft, hand stays live.
  applyTransaction(playerId, -h.bet, 'bet', 'blackjack');

  const moved = h.cards.pop(); // the matched card starts the new hand
  h.cards.push(session.deck.pop()); // current hand draws its second card
  const nh = newHand([moved, session.deck.pop()], h.bet); // new hand draws too
  session.hands.splice(session.active + 1, 0, nh);

  // Each hand (aces included) is played out normally; only a hand already at
  // 21 auto-stands so you don't waste a turn on it.
  if (handValue(h.cards).total >= 21) h.done = true;
  if (handValue(nh.cards).total >= 21) nh.done = true;

  if (h.done) return advance(playerId, session);
  return view(session, getPlayer(playerId).balance);
}
