import { randomInt } from 'node:crypto';
import pokersolver from 'pokersolver';
import { applyTransaction, getPlayer } from './db.js';

const { Hand } = pokersolver;

// One global 6-max Texas Hold'em table, modeled on crash.js: a single shared
// server-side game, 'poker:state' broadcasts on every change, REST for actions.
// Wallet ledger is touched ONLY at sit-down (debit buy-in) and stand-up
// (credit remaining stack); chips on the table live in memory.
// Future work: multiple tables, chat, straddles, run-it-twice, rabbit hunt,
// persisted hand history.

// ---------- tuning ----------

const SEATS = 6;
const SMALL_BLIND = 5;
const BIG_BLIND = 10;
const MIN_BUYIN = 200;
const MAX_BUYIN = 1000;
const TURN_MS = Number(process.env.POKER_TURN_MS) || 25000; // per-decision clock
const HAND_END_PAUSE_MS = 4000; // result stays on screen before the next deal
const NEXT_HAND_DELAY_MS = 1200; // breath between "enough players" and dealing
const DISCONNECT_GRACE_MS = 10000; // page refreshes shouldn't lose your seat

function gameError(code, message) {
  const err = new Error(message);
  err.code = code;
  err.expose = true; // sendError turns this into a 400 with the message
  return err;
}

// ---------- deck ----------

const SUITS = ['♠', '♥', '♦', '♣'];
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

function freshDeck() {
  const deck = [];
  for (const suit of SUITS) for (const rank of RANKS) deck.push({ rank, suit });
  // Fisher–Yates with crypto RNG (same as blackjack.js).
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// pokersolver wants 'As' / 'Td' style strings.
const SUIT_CODE = { '♠': 's', '♥': 'h', '♦': 'd', '♣': 'c' };
const toSolver = (c) => (c.rank === '10' ? 'T' : c.rank) + SUIT_CODE[c.suit];

// ---------- side pots ----------

/**
 * Split the hand's chips into a main pot and side pots.
 *
 * Walk up the "commitment levels": repeatedly take the smallest remaining
 * commitment among players still holding a live (unfolded) hand, collect up
 * to that many chips from EVERYONE who still has chips in (folded players'
 * dead money included), and make that a pot contested by the live players
 * who covered the level. All-in players therefore stop being eligible once
 * their chips run out, and an uncalled overbet naturally becomes a final
 * "pot" only its bettor is eligible for — i.e. it's returned to them.
 */
function buildPots(entries) {
  const remaining = entries.map((e) => ({
    playerId: e.playerId,
    folded: e.folded,
    left: e.committed,
  }));
  const pots = []; // { amount, eligible: [playerId] }
  for (;;) {
    const live = remaining.filter((p) => !p.folded && p.left > 0);
    if (live.length === 0) {
      // Only dead (folded) chips remain — sweep them into the last pot.
      const dead = remaining.reduce((t, p) => t + p.left, 0);
      remaining.forEach((p) => (p.left = 0));
      if (dead > 0 && pots.length > 0) pots[pots.length - 1].amount += dead;
      return pots;
    }
    const level = Math.min(...live.map((p) => p.left));
    let amount = 0;
    const eligible = [];
    for (const p of remaining) {
      const take = Math.min(p.left, level);
      amount += take;
      p.left -= take;
      if (!p.folded && take === level) eligible.push(p.playerId);
    }
    pots.push({ amount, eligible });
  }
}

// ---------- table ----------

export function createPokerTable(io, pushWallet) {
  // seat: { playerId, name, stack, disconnected, leaving, sittingOut, graceTimer } | null
  const seats = new Array(SEATS).fill(null);
  // FIFO waitlist when the table is full: { playerId, name, buyIn }. No tokens
  // are debited until the player is actually seated (see fillSeatsFromWaitlist).
  const waitlist = [];
  let hand = null;
  let handCounter = 0;
  let lastResult = null; // summary of the last finished hand (in-memory only)
  let dealerSeat = -1; // rotates to the next dealt-in seat each hand
  let turnTimer = null;
  let startTimer = null;
  let serial = 0; // bumps on every broadcast so clients/tests can dedupe

  const seatOf = (playerId) =>
    seats.findIndex((s) => s && s.playerId === playerId);
  const entryAt = (seat) => hand?.entries.find((e) => e.seat === seat);
  const liveStreet = () =>
    hand && hand.street !== 'showdown' && hand.street !== 'complete';

  function snapshot() {
    return {
      serial,
      blinds: { small: SMALL_BLIND, big: BIG_BLIND },
      buyIn: { min: MIN_BUYIN, max: MAX_BUYIN },
      seats: seats.map(
        (s) =>
          s && {
            playerId: s.playerId,
            name: s.name,
            stack: s.stack,
            disconnected: s.disconnected,
            sittingOut: s.sittingOut,
          },
      ),
      waitlist: waitlist.map((w) => ({ playerId: w.playerId, name: w.name })),
      hand: hand && {
        id: hand.id,
        street: hand.street, // preflop|flop|turn|river|showdown|complete
        board: hand.board,
        pot: hand.entries.reduce((t, e) => t + e.committed, 0),
        currentBet: hand.currentBet,
        minRaiseTo: hand.currentBet + hand.lastRaiseSize,
        dealerSeat: hand.dealerSeat,
        actionSeat: hand.actionSeat,
        turnEndsIn: hand.actionDeadline
          ? Math.max(0, hand.actionDeadline - Date.now())
          : null,
        players: hand.entries.map((e) => ({
          playerId: e.playerId,
          name: e.name,
          seat: e.seat,
          folded: e.folded,
          allIn: e.allIn,
          streetBet: e.streetBet,
          committed: e.committed,
          // Hole cards appear here ONLY at showdown, only for live hands.
          cards: hand.street === 'showdown' && !e.folded ? e.hole : null,
        })),
      },
      lastResult,
    };
  }

  function broadcast() {
    serial++;
    io.emit('poker:state', snapshot());
  }

  // ---------- seating ----------

  function sit(playerId, buyIn) {
    if (seatOf(playerId) !== -1)
      throw gameError('ALREADY_SEATED', 'You are already at the table');
    if (waitlist.some((w) => w.playerId === playerId))
      throw gameError('ALREADY_WAITLISTED', 'You are already on the waitlist');
    if (buyIn < MIN_BUYIN || buyIn > MAX_BUYIN)
      throw gameError(
        'BAD_BUYIN',
        `Buy-in must be between ${MIN_BUYIN} and ${MAX_BUYIN}`,
      );
    const player = getPlayer(playerId);
    if (!player) throw gameError('NOT_FOUND', 'Player not found');

    const seatIdx = seats.findIndex((s) => s === null);
    if (seatIdx === -1) {
      // Table full → join the FIFO waitlist. Nothing is debited now; the buy-in
      // is taken when a seat opens and we seat them (fillSeatsFromWaitlist).
      if (player.balance < MIN_BUYIN)
        throw gameError('INSUFFICIENT_FUNDS', 'Not enough tokens to buy in');
      waitlist.push({ playerId, name: player.name, buyIn });
      broadcast();
      return { waitlisted: true, position: waitlist.length };
    }

    // Overdraft check + ledger entry happen atomically here.
    const balance = applyTransaction(playerId, -buyIn, 'bet', 'poker');
    seats[seatIdx] = {
      playerId,
      name: player.name,
      stack: buyIn,
      disconnected: false,
      leaving: false,
      sittingOut: false,
      graceTimer: null,
    };
    pushWallet(playerId, balance);
    broadcast();
    maybeStartHand();
    return { balance, seat: seatIdx };
  }

  /**
   * Seat as many waitlisted players as there are open seats. Called only at
   * safe moments (between hands). Skips anyone no longer connected or who can no
   * longer afford the minimum; clamps the buy-in to their current balance.
   */
  function fillSeatsFromWaitlist() {
    while (waitlist.length && seats.includes(null)) {
      const w = waitlist[0];
      const connected = io.sockets.adapter.rooms.get(
        `player:${w.playerId}`,
      )?.size;
      const player = getPlayer(w.playerId);
      if (!connected || !player || seatOf(w.playerId) !== -1) {
        waitlist.shift(); // gone, missing, or somehow already seated
        continue;
      }
      const amount = Math.min(w.buyIn, player.balance);
      if (amount < MIN_BUYIN) {
        waitlist.shift(); // can't afford the minimum anymore — drop them
        continue;
      }
      waitlist.shift();
      const seatIdx = seats.findIndex((s) => s === null);
      const balance = applyTransaction(w.playerId, -amount, 'bet', 'poker');
      seats[seatIdx] = {
        playerId: w.playerId,
        name: player.name,
        stack: amount,
        disconnected: false,
        leaving: false,
        sittingOut: false,
        graceTimer: null,
      };
      pushWallet(w.playerId, balance);
    }
  }

  /** Voluntary sit-out: keep the seat and stack, but skip future hands. */
  function setSitOut(playerId, sitOut) {
    const seatIdx = seatOf(playerId);
    if (seatIdx === -1) throw gameError('NOT_SEATED', 'You are not seated');
    seats[seatIdx].sittingOut = sitOut === true;
    broadcast();
    // Takes effect from the next hand; the current hand (if any) plays out.
    if (!seats[seatIdx].sittingOut) maybeStartHand();
    return { sittingOut: seats[seatIdx].sittingOut, seat: seatIdx };
  }

  /** Credit the remaining stack back to the wallet and free the seat. */
  function standUp(seatIdx) {
    const seat = seats[seatIdx];
    seats[seatIdx] = null;
    clearTimeout(seat.graceTimer);
    if (seat.stack > 0) {
      const balance = applyTransaction(
        seat.playerId,
        seat.stack,
        'payout',
        'poker',
      );
      pushWallet(seat.playerId, balance);
      return balance;
    }
    return getPlayer(seat.playerId)?.balance ?? 0;
  }

  function leave(playerId) {
    const seatIdx = seatOf(playerId);
    if (seatIdx === -1) {
      // Not seated — they may just be waiting in line. No tokens to return.
      const wi = waitlist.findIndex((w) => w.playerId === playerId);
      if (wi !== -1) {
        waitlist.splice(wi, 1);
        broadcast();
        return { left: 'waitlist' };
      }
      throw gameError('NOT_SEATED', 'You are not seated');
    }
    const entry = liveStreet() ? hand.byId.get(playerId) : null;
    if (entry && !entry.folded) {
      if (entry.allIn) {
        // No actions left to take — let the hand resolve, cash out after.
        seats[seatIdx].leaving = true;
        broadcast();
        return { pending: true };
      }
      foldOutOfTurn(entry); // forfeit the live hand, chips stay in the pot
    }
    const balance = standUp(seatIdx);
    // A seat just opened. Only refill between hands; mid-hand the seat stays
    // empty until finishHand cleanup.
    if (!hand) {
      fillSeatsFromWaitlist();
      maybeStartHand();
    }
    broadcast();
    return { balance };
  }

  // ---------- hand lifecycle ----------

  function maybeStartHand() {
    if (hand || startTimer) return;
    const ready = seats.filter(
      (s) => s && s.stack > 0 && !s.disconnected && !s.leaving && !s.sittingOut,
    );
    if (ready.length < 2) return;
    startTimer = setTimeout(() => {
      startTimer = null;
      startHand();
    }, NEXT_HAND_DELAY_MS);
  }

  function startHand() {
    if (hand) return;
    const eligible = [];
    for (let i = 0; i < SEATS; i++) {
      const s = seats[i];
      if (s && s.stack > 0 && !s.disconnected && !s.leaving && !s.sittingOut)
        eligible.push(i);
    }
    if (eligible.length < 2) return;
    lastResult = null; // clear the previous hand's banner now the new hand begins

    // Rotate the button to the next dealt-in seat.
    for (let i = 1; i <= SEATS; i++) {
      const s = (dealerSeat + i + SEATS) % SEATS;
      if (eligible.includes(s)) {
        dealerSeat = s;
        break;
      }
    }

    const deck = freshDeck();
    hand = {
      id: ++handCounter,
      deck,
      board: [],
      street: 'preflop',
      entries: [],
      byId: new Map(),
      dealerSeat,
      currentBet: 0,
      lastRaiseSize: BIG_BLIND,
      actionSeat: -1,
      actionDeadline: null,
    };
    for (const i of eligible) {
      const s = seats[i];
      const e = {
        playerId: s.playerId,
        name: s.name,
        seat: i,
        hole: [deck.pop(), deck.pop()],
        folded: false,
        allIn: false,
        streetBet: 0, // chips put in this betting round
        committed: 0, // chips put in this whole hand (drives the pots)
        acted: false,
      };
      hand.entries.push(e);
      hand.byId.set(e.playerId, e);
    }

    // Blinds. Heads-up: the dealer is the small blind and acts first preflop.
    const headsUp = hand.entries.length === 2;
    const sbSeat = headsUp ? dealerSeat : nextEntrySeat(dealerSeat);
    const bbSeat = nextEntrySeat(sbSeat);
    postBlind(entryAt(sbSeat), SMALL_BLIND);
    postBlind(entryAt(bbSeat), BIG_BLIND);
    hand.currentBet = BIG_BLIND;

    // Hole cards go ONLY to their owner's private room — never broadcast.
    for (const e of hand.entries) sendHole(e);

    advanceTurn(bbSeat); // first to act preflop sits left of the big blind
    broadcast();
  }

  function postBlind(entry, amount) {
    commit(entry, Math.min(amount, seats[entry.seat].stack));
  }

  function sendHole(entry) {
    io.to(`player:${entry.playerId}`).emit('poker:hole', {
      handId: hand.id,
      cards: entry.hole,
    });
  }

  // ---------- turn engine ----------

  function nextEntrySeat(from) {
    for (let i = 1; i <= SEATS; i++) {
      const s = (from + i) % SEATS;
      if (entryAt(s)) return s;
    }
    return -1;
  }

  /** Next seat that still owes a decision this betting round, or -1. */
  function nextActorSeat(from) {
    for (let i = 1; i <= SEATS; i++) {
      const s = (from + i) % SEATS;
      const e = entryAt(s);
      if (!e || e.folded || e.allIn) continue;
      if (!e.acted || e.streetBet < hand.currentBet) return s;
    }
    return -1;
  }

  function advanceTurn(fromSeat) {
    clearTimeout(turnTimer);
    const next = nextActorSeat(fromSeat);
    if (next === -1) return endStreet();
    hand.actionSeat = next;
    const seat = seats[next];
    if (!seat || seat.disconnected) return autoAct(next); // don't make the table wait
    hand.actionDeadline = Date.now() + TURN_MS;
    turnTimer = setTimeout(onTurnTimeout, TURN_MS);
  }

  /** Timer expiry / disconnected player: check if it's free, otherwise fold. */
  function autoAct(seat) {
    const e = entryAt(seat);
    if (e.streetBet === hand.currentBet) {
      e.acted = true;
      advanceTurn(seat);
    } else {
      doFold(e);
    }
  }

  function onTurnTimeout() {
    if (!hand || hand.actionSeat === -1 || !liveStreet()) return;
    autoAct(hand.actionSeat);
    broadcast();
  }

  function commit(entry, amount) {
    seats[entry.seat].stack -= amount;
    entry.streetBet += amount;
    entry.committed += amount;
    if (seats[entry.seat].stack === 0) entry.allIn = true;
  }

  // ---------- player actions ----------

  function act(playerId, action, amount) {
    if (!liveStreet()) throw gameError('NO_HAND', 'No hand in progress');
    const entry = hand.byId.get(playerId);
    if (!entry) throw gameError('NOT_IN_HAND', 'You are not in this hand');
    if (entry.folded) throw gameError('FOLDED', 'You already folded');
    if (hand.actionSeat !== entry.seat)
      throw gameError('NOT_YOUR_TURN', 'Not your turn');

    switch (action) {
      case 'fold':
        doFold(entry);
        break;
      case 'check':
        if (entry.streetBet !== hand.currentBet)
          throw gameError('CANT_CHECK', 'There is a bet — call, raise or fold');
        entry.acted = true;
        advanceTurn(entry.seat);
        break;
      case 'call':
        doCall(entry);
        break;
      case 'bet': // a bet is just a raise from 0
      case 'raise':
        doRaise(entry, Math.trunc(Number(amount)));
        break;
      case 'allin':
        doAllIn(entry);
        break;
      default:
        throw gameError('BAD_ACTION', 'Unknown action');
    }
    broadcast();
  }

  function doFold(entry) {
    entry.folded = true;
    entry.acted = true;
    const live = hand.entries.filter((e) => !e.folded);
    if (live.length === 1) return winByFold(live[0]);
    advanceTurn(entry.seat);
  }

  /** Fold a player who is leaving/disconnected even when it isn't their turn. */
  function foldOutOfTurn(entry) {
    if (entry.folded) return;
    if (hand.actionSeat === entry.seat) {
      clearTimeout(turnTimer);
      doFold(entry); // normal in-turn fold, advances the action
      return;
    }
    entry.folded = true;
    const live = hand.entries.filter((e) => !e.folded);
    if (live.length === 1) winByFold(live[0]);
    // Otherwise nothing else changes: the turn engine skips folded players.
  }

  function doCall(entry) {
    const owe = hand.currentBet - entry.streetBet;
    if (owe <= 0) {
      entry.acted = true; // nothing to call — treat as a check
      advanceTurn(entry.seat);
      return;
    }
    commit(entry, Math.min(owe, seats[entry.seat].stack)); // short call = all-in
    entry.acted = true;
    advanceTurn(entry.seat);
  }

  /** Raise TO `target` chips total for this street ("raise to X"). */
  function doRaise(entry, target) {
    const stack = seats[entry.seat].stack;
    if (!Number.isFinite(target) || target <= hand.currentBet)
      throw gameError('BAD_RAISE', 'Raise must exceed the current bet');
    const add = target - entry.streetBet;
    if (add > stack) throw gameError('BAD_RAISE', 'Not enough chips');
    const isAllIn = add === stack;
    const raiseSize = target - hand.currentBet;
    if (raiseSize < hand.lastRaiseSize && !isAllIn)
      throw gameError(
        'BAD_RAISE',
        `Minimum raise is to ${hand.currentBet + hand.lastRaiseSize}`,
      );
    commit(entry, add);
    hand.currentBet = target;
    // Only a full raise resets the min-raise size; a short all-in doesn't.
    if (raiseSize >= hand.lastRaiseSize) hand.lastRaiseSize = raiseSize;
    // Reopen the action: everyone else owes a decision again.
    // (Lean simplification: a short all-in also reopens raising; strict rules
    // would limit players who already acted to calling.)
    for (const e of hand.entries) e.acted = false;
    entry.acted = true;
    advanceTurn(entry.seat);
  }

  function doAllIn(entry) {
    const stack = seats[entry.seat].stack;
    if (stack <= 0) throw gameError('NO_CHIPS', 'No chips left');
    const target = entry.streetBet + stack;
    if (target <= hand.currentBet) {
      // Shoving less than the bet is just a call for less.
      commit(entry, stack);
      entry.acted = true;
      advanceTurn(entry.seat);
      return;
    }
    doRaise(entry, target);
  }

  // ---------- street / hand resolution ----------

  function endStreet() {
    clearTimeout(turnTimer);
    hand.actionSeat = -1;
    hand.actionDeadline = null;
    if (hand.street === 'river') return showdown();

    for (const e of hand.entries) {
      e.streetBet = 0;
      e.acted = false;
    }
    hand.currentBet = 0;
    hand.lastRaiseSize = BIG_BLIND;
    if (hand.street === 'preflop') {
      hand.street = 'flop';
      hand.board.push(hand.deck.pop(), hand.deck.pop(), hand.deck.pop());
    } else if (hand.street === 'flop') {
      hand.street = 'turn';
      hand.board.push(hand.deck.pop());
    } else {
      hand.street = 'river';
      hand.board.push(hand.deck.pop());
    }

    // If at most one player can still act (everyone else is all-in), there is
    // no more betting — run the board out to showdown.
    const canAct = hand.entries.filter((e) => !e.folded && !e.allIn);
    if (canAct.length <= 1) return endStreet();

    advanceTurn(hand.dealerSeat); // postflop action starts left of the button
  }

  /** Everyone else folded: winner takes the pot without revealing. */
  function winByFold(winner) {
    const pot = hand.entries.reduce((t, e) => t + e.committed, 0);
    seats[winner.seat].stack += pot;
    hand.street = 'complete';
    lastResult = {
      handId: hand.id,
      type: 'fold',
      board: hand.board,
      pots: [
        {
          amount: pot,
          winners: [
            {
              playerId: winner.playerId,
              name: winner.name,
              amount: pot,
              handName: null,
            },
          ],
        },
      ],
      reveals: [], // nobody shows
    };
    finishHand();
  }

  function showdown() {
    hand.street = 'showdown';
    const contenders = hand.entries.filter((e) => !e.folded);
    const solved = new Map(
      contenders.map((e) => [
        e.playerId,
        Hand.solve([...e.hole, ...hand.board].map(toSolver)),
      ]),
    );

    const potResults = [];
    for (const pot of buildPots(hand.entries)) {
      const hands = pot.eligible.map((id) => solved.get(id));
      const winningHands = Hand.winners(hands);
      const winnerIds = pot.eligible.filter((id, k) =>
        winningHands.includes(hands[k]),
      );
      // Split evenly; odd chips go to the earliest winners in seat order.
      const share = Math.floor(pot.amount / winnerIds.length);
      let remainder = pot.amount - share * winnerIds.length;
      const winners = [];
      for (const id of winnerIds) {
        const e = hand.byId.get(id);
        const amount = share + (remainder > 0 ? 1 : 0);
        if (remainder > 0) remainder--;
        seats[e.seat].stack += amount;
        winners.push({
          playerId: id,
          name: e.name,
          amount,
          handName: solved.get(id).descr,
        });
      }
      potResults.push({ amount: pot.amount, winners });
    }

    lastResult = {
      handId: hand.id,
      type: 'showdown',
      board: hand.board,
      pots: potResults,
      // Only hands that reached showdown are revealed.
      reveals: contenders.map((e) => ({
        playerId: e.playerId,
        name: e.name,
        seat: e.seat,
        cards: e.hole,
        handName: solved.get(e.playerId).descr,
      })),
    };
    finishHand();
  }

  /** Show the result for a beat, then clean the table and deal again. */
  function finishHand() {
    clearTimeout(turnTimer);
    hand.actionSeat = -1;
    hand.actionDeadline = null;
    broadcast();
    setTimeout(() => {
      hand = null;
      // Stand up players who busted, left mid-hand, or never came back.
      // (Sitting-out players keep their seat and stack — they're not stood up.)
      for (let i = 0; i < SEATS; i++) {
        const s = seats[i];
        if (s && (s.stack === 0 || s.leaving || s.disconnected)) standUp(i);
      }
      fillSeatsFromWaitlist(); // seats just opened — pull in anyone waiting
      broadcast();
      maybeStartHand();
    }, HAND_END_PAUSE_MS);
  }

  // ---------- connection tracking ----------

  function onPlayerConnected(playerId) {
    const seatIdx = seatOf(playerId);
    if (seatIdx === -1) return;
    const seat = seats[seatIdx];
    clearTimeout(seat.graceTimer);
    seat.graceTimer = null;
    if (seat.disconnected) {
      seat.disconnected = false;
      broadcast();
      maybeStartHand();
    }
    // Re-send hole cards in case this is a mid-hand reconnect. Socket.IO's
    // auto-reconnect re-emits `register` but not `poker:subscribe`, so without
    // this the player would lose sight of their own cards for the rest of the
    // hand. Emit to the room so any of the player's sockets receives it.
    const entry = hand && hand.byId.get(playerId);
    if (entry && !entry.folded) {
      io.to(`player:${playerId}`).emit('poker:hole', { handId: hand.id, cards: entry.hole });
    }
  }

  io.on('connection', (socket) => {
    socket.on('register', (playerId) => {
      if (typeof playerId === 'string' && playerId) {
        socket.data.playerId = playerId;
        onPlayerConnected(playerId);
      }
    });

    // Late joiners get the current state; seated reconnects get their cards back.
    socket.on('poker:subscribe', (playerId) => {
      if (typeof playerId === 'string' && playerId) {
        socket.data.playerId = playerId;
        onPlayerConnected(playerId);
      }
      socket.emit('poker:state', snapshot());
      const e = hand && hand.byId.get(socket.data.playerId);
      if (e && !e.folded)
        socket.emit('poker:hole', { handId: hand.id, cards: e.hole });
    });

    socket.on('disconnect', () => {
      const playerId = socket.data.playerId;
      if (!playerId) return;
      // Another tab/socket may still be registered for this player.
      if (io.sockets.adapter.rooms.get(`player:${playerId}`)?.size) return;
      // If they were only waiting in line, drop them (nothing was committed).
      const wi = waitlist.findIndex((w) => w.playerId === playerId);
      if (wi !== -1) {
        waitlist.splice(wi, 1);
        broadcast();
      }
      const seatIdx = seatOf(playerId);
      if (seatIdx === -1) return;
      const seat = seats[seatIdx];
      clearTimeout(seat.graceTimer);
      seat.graceTimer = setTimeout(() => {
        seat.graceTimer = null;
        if (seats[seatIdx] !== seat) return; // already stood up
        seat.disconnected = true;
        const e = liveStreet() ? hand.byId.get(playerId) : null;
        if (!e || e.folded) {
          // Not in a live hand — free the seat and cash them out now.
          standUp(seatIdx);
        } else if (hand.actionSeat === e.seat) {
          clearTimeout(turnTimer);
          autoAct(e.seat); // their turn right now: check or fold immediately
        }
        // Otherwise they auto-fold when action reaches them (advanceTurn),
        // and finishHand stands them up at the end of the hand.
        broadcast();
      }, DISCONNECT_GRACE_MS);
    });
  });

  return { sit, leave, act, setSitOut };
}
