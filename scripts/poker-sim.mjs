// Throwaway end-to-end exercise of the poker table against a running dev
// server (node scripts/poker-sim.mjs, server on :3001). Three real
// socket.io clients sit down with real wallets and play scripted hands:
//
//   hand 1: everyone folds            → fold-win, pot 15, NO reveals
//   hand 2: everyone calls/checks     → 3-way showdown, winner re-verified
//   hand 3: first actor never acts    → 25s turn timer auto-folds them
//   hand 4: everyone shoves preflop   → all-in with a side pot (C is short)
//
// Then everyone stands up and the wallet ledger is audited: per-player
// balance = 1000 − buy-in + cash-out, and poker ledger entries sum to 0.
// Every poker:state received by every client is checked for hole-card leaks.

import { io } from 'socket.io-client';
import pokersolver from 'pokersolver';

const { Hand } = pokersolver;
const BASE = 'http://localhost:3001';

// ---------- tiny assert/report harness ----------

const failures = [];
let checks = 0;
function assert(cond, msg) {
  checks++;
  if (cond) console.log('  ok:', msg);
  else {
    failures.push(msg);
    console.error('  FAIL:', msg);
  }
}

async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(json.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json;
}
const get = async (path) => (await fetch(BASE + path)).json();

function waitFor(pred, ms, label) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const v = pred();
      if (v) {
        clearInterval(iv);
        resolve(v);
      } else if (Date.now() - t0 > ms) {
        clearInterval(iv);
        reject(new Error('timeout waiting for: ' + label));
      }
    }, 100);
  });
}

// ---------- local re-implementations for independent verification ----------

const SUIT_CODE = { '♠': 's', '♥': 'h', '♦': 'd', '♣': 'c' };
const toSolver = (c) => (c.rank === '10' ? 'T' : c.rank) + SUIT_CODE[c.suit];

function buildPotsLocal(entries) {
  const remaining = entries.map((e) => ({ ...e, left: e.committed }));
  const pots = [];
  for (;;) {
    const live = remaining.filter((p) => !p.folded && p.left > 0);
    if (live.length === 0) {
      const dead = remaining.reduce((t, p) => t + p.left, 0);
      remaining.forEach((p) => (p.left = 0));
      if (dead > 0 && pots.length) pots[pots.length - 1].amount += dead;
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

// ---------- shared scenario state ----------

const scenarioOrder = ['foldWin', 'callDown', 'timerTest', 'allInTest'];
let scenarioIdx = 0;
const scenarioByHand = new Map(); // handId -> scenario name
const handsSeen = []; // hand ids in deal order
const handStart = new Map(); // handId -> { streetBets, pot } from first preflop state
const results = new Map(); // handId -> lastResult
const showdownCommits = new Map(); // handId -> [{playerId, folded, committed}]
const sleeper = { seat: null, playerId: null }; // timerTest victim
const privacyViolations = [];
let invariantViolations = [];
let invariantEnabled = false;
let expectedOnTable = 0;

function scenarioFor(state) {
  const id = state.hand.id;
  if (!scenarioByHand.has(id)) {
    scenarioByHand.set(id, scenarioOrder[scenarioIdx] ?? 'foldEverything');
    if (scenarioIdx < scenarioOrder.length) scenarioIdx++;
    handsSeen.push(id);
    if (state.hand.street === 'preflop') {
      handStart.set(id, {
        streetBets: state.hand.players.map((p) => p.streetBet).sort((a, b) => a - b),
        pot: state.hand.pot,
      });
    }
  }
  return scenarioByHand.get(id);
}

// ---------- clients ----------

function makeClient(player) {
  const c = {
    player,
    socket: io(BASE),
    latest: null,
    holes: new Map(), // handId -> cards
    holeCounts: new Map(), // handId -> number of poker:hole events
    actions: [], // { handId, action }
    handledTurns: new Set(),
    acting: false,
  };
  c.socket.on('connect', () => {
    c.socket.emit('register', player.id);
    c.socket.emit('poker:subscribe', player.id);
  });
  c.socket.on('poker:hole', (h) => {
    c.holes.set(h.handId, h.cards);
    c.holeCounts.set(h.handId, (c.holeCounts.get(h.handId) ?? 0) + 1);
  });
  c.socket.on('poker:state', (s) => {
    checkPrivacy(c, s);
    checkInvariant(s);
    c.latest = s;
    onState(c, s).catch((err) =>
      failures.push(`onState(${player.name}): ${err.message}`),
    );
  });
  return c;
}

function checkPrivacy(c, s) {
  const raw = JSON.stringify(s);
  if (raw.includes('"deck"') || raw.includes('"hole"')) {
    privacyViolations.push(`${c.player.name}: state contains deck/hole key`);
  }
  for (const p of s.hand?.players ?? []) {
    if (!p.cards) continue;
    if (s.hand.street !== 'showdown') {
      privacyViolations.push(
        `${c.player.name}: saw cards for ${p.name} on street ${s.hand.street}`,
      );
    } else if (p.folded) {
      privacyViolations.push(`${c.player.name}: folded ${p.name} was revealed`);
    }
  }
}

/** chips on table (stacks + live pot) must always equal buy-ins − cash-outs. */
function checkInvariant(s) {
  if (!invariantEnabled) return;
  const stacks = s.seats.reduce((t, x) => t + (x ? x.stack : 0), 0);
  // After showdown/fold-win the pot has already been paid into stacks, so
  // only count the pot while the hand is live.
  const live = s.hand && s.hand.street !== 'showdown' && s.hand.street !== 'complete';
  const total = stacks + (live ? s.hand.pot : 0);
  if (total !== expectedOnTable) {
    invariantViolations.push(
      `serial ${s.serial}: chips on table ${total} != expected ${expectedOnTable} (street ${s.hand?.street})`,
    );
  }
}

async function onState(c, s) {
  if (!s.hand) return;
  const scen = scenarioFor(s);
  if (s.hand.street === 'showdown' && !showdownCommits.has(s.hand.id)) {
    showdownCommits.set(
      s.hand.id,
      s.hand.players.map((p) => ({
        playerId: p.playerId,
        folded: p.folded,
        committed: p.committed,
      })),
    );
  }
  if (s.lastResult && !results.has(s.lastResult.handId)) {
    results.set(s.lastResult.handId, s.lastResult);
  }
  if (s.hand.street === 'showdown' || s.hand.street === 'complete') return;

  const me = s.hand.players.find((p) => p.playerId === c.player.id);
  if (!me || s.hand.actionSeat !== me.seat) return;

  // timerTest: remember whoever acts first this hand — they go to sleep.
  if (scen === 'timerTest' && sleeper.seat === null) {
    sleeper.seat = s.hand.actionSeat;
    sleeper.playerId = c.player.id;
    console.log(`  (timer test: ${c.player.name} is the sleeper, will not act)`);
  }

  const turnKey = `${s.hand.id}:${s.hand.street}:${s.hand.actionSeat}:${s.hand.currentBet}`;
  if (c.handledTurns.has(turnKey) || c.acting) return;

  const toCall = s.hand.currentBet - me.streetBet;
  let action = null;
  if (scen === 'foldWin') action = 'fold';
  else if (scen === 'callDown') action = toCall > 0 ? 'call' : 'check';
  else if (scen === 'timerTest') {
    if (c.player.id === sleeper.playerId) return; // let the clock run out
    action = toCall > 0 ? 'call' : 'check';
  } else if (scen === 'allInTest') action = 'allin';
  else action = 'fold'; // any extra hands after the script: fold everything

  c.handledTurns.add(turnKey);
  c.acting = true;
  try {
    await post('/api/games/poker/action', { playerId: c.player.id, action });
    c.actions.push({ handId: s.hand.id, action });
  } catch (err) {
    failures.push(`${c.player.name} action ${action} rejected: ${err.message}`);
  } finally {
    c.acting = false;
  }
}

// ---------- independent showdown verification ----------

function verifyShowdown(label, r, commits) {
  const pots = buildPotsLocal(commits);
  assert(pots.length === r.pots.length, `${label}: pot count ${r.pots.length} matches recompute`);
  const solverFor = (pid) => {
    const rev = r.reveals.find((x) => x.playerId === pid);
    return Hand.solve([...rev.cards, ...r.board].map(toSolver));
  };
  pots.forEach((pot, i) => {
    if (!r.pots[i]) return;
    assert(pot.amount === r.pots[i].amount, `${label}: pot ${i} amount ${r.pots[i].amount}`);
    const hands = pot.eligible.map(solverFor);
    const winning = Hand.winners(hands);
    const expected = pot.eligible.filter((id, k) => winning.includes(hands[k])).sort();
    const actual = r.pots[i].winners.map((w) => w.playerId).sort();
    assert(
      JSON.stringify(expected) === JSON.stringify(actual),
      `${label}: pot ${i} winner(s) match pokersolver (${r.pots[i].winners.map((w) => `${w.name}: ${w.handName}`).join(' | ')})`,
    );
    const paid = r.pots[i].winners.reduce((t, w) => t + w.amount, 0);
    assert(paid === pot.amount, `${label}: pot ${i} fully paid (${paid})`);
  });
  return pots;
}

// ---------- main ----------

async function main() {
  console.log('creating players…');
  const A = await post('/api/players', { name: 'SimA' });
  const B = await post('/api/players', { name: 'SimB' });
  const C = await post('/api/players', { name: 'SimC' });
  const clients = [A, B, C].map(makeClient);
  const [cA, cB, cC] = clients;
  await waitFor(() => clients.every((c) => c.latest), 8000, 'initial poker:state');

  console.log('\n— seating —');
  // invalid buy-in is rejected before touching the wallet
  let rejected = false;
  try {
    await post('/api/games/poker/sit', { playerId: A.id, buyIn: 50 });
  } catch (err) {
    rejected = err.status === 400;
  }
  assert(rejected, 'buy-in below minimum rejected with 400');

  const buyIns = { [A.id]: 1000, [B.id]: 1000, [C.id]: 200 };
  const sitA = await post('/api/games/poker/sit', { playerId: A.id, buyIn: 1000 });
  const sitB = await post('/api/games/poker/sit', { playerId: B.id, buyIn: 1000 });
  const sitC = await post('/api/games/poker/sit', { playerId: C.id, buyIn: 200 });
  assert(sitA.balance === 0, 'A wallet 1000→0 after buy-in 1000');
  assert(sitB.balance === 0, 'B wallet 1000→0 after buy-in 1000');
  assert(sitC.balance === 800, 'C wallet 1000→800 after buy-in 200');
  expectedOnTable = 2200;
  invariantEnabled = true;

  console.log('\n— hand 1: fold-win —');
  const h1 = await waitFor(() => handsSeen[0], 15000, 'hand 1 to start');
  const r1 = await waitFor(() => results.get(h1), 30000, 'hand 1 result');
  const start1 = handStart.get(h1);
  assert(
    JSON.stringify(start1?.streetBets) === JSON.stringify([0, 5, 10]),
    `blinds posted 5/10 at deal (street bets ${JSON.stringify(start1?.streetBets)})`,
  );
  assert(start1?.pot === 15, 'preflop pot = 15 (SB+BB)');
  assert(r1.type === 'fold', 'hand 1 ended by folds');
  assert(r1.reveals.length === 0, 'fold-win reveals nothing');
  assert(r1.pots[0]?.amount === 15 && r1.pots[0]?.winners[0]?.amount === 15, 'BB collects the 15 blind pot');

  console.log('\n— hand 2: call down to showdown —');
  const h2 = await waitFor(() => handsSeen[1], 20000, 'hand 2 to start');
  const r2 = await waitFor(() => results.get(h2), 60000, 'hand 2 result');
  assert(r2.type === 'showdown', 'hand 2 reached showdown');
  assert(r2.board.length === 5, 'full 5-card board dealt');
  assert(r2.reveals.length === 3, 'all 3 players revealed at showdown');
  for (const c of clients) {
    const rev = r2.reveals.find((x) => x.playerId === c.player.id);
    assert(
      JSON.stringify(rev?.cards) === JSON.stringify(c.holes.get(h2)),
      `${c.player.name}'s revealed cards match the hole cards sent privately`,
    );
  }
  verifyShowdown('hand 2', r2, showdownCommits.get(h2));

  console.log('\n— hand 3: turn timer auto-fold (~25s wait) —');
  const h3 = await waitFor(() => handsSeen[2], 20000, 'hand 3 to start');
  const r3 = await waitFor(() => results.get(h3), 90000, 'hand 3 result');
  const sleeperClient = clients.find((c) => c.player.id === sleeper.playerId);
  assert(!!sleeperClient, 'a sleeper was designated');
  assert(
    sleeperClient.actions.every((a) => a.handId !== h3),
    `sleeper ${sleeperClient?.player.name} posted no actions in hand 3`,
  );
  assert(
    !r3.reveals.some((x) => x.playerId === sleeper.playerId) &&
      !r3.pots.some((p) => p.winners.some((w) => w.playerId === sleeper.playerId)),
    'sleeper was auto-folded by the turn timer (not in reveals or winners)',
  );
  assert(r3.type === 'showdown' && r3.reveals.length === 2, 'remaining 2 players reached showdown');
  verifyShowdown('hand 3', r3, showdownCommits.get(h3));

  console.log('\n— hand 4: three-way all-in, side pot —');
  const h4 = await waitFor(() => handsSeen[3], 20000, 'hand 4 to start');
  const r4 = await waitFor(() => results.get(h4), 60000, 'hand 4 result');
  assert(r4.type === 'showdown', 'all-in hand reached showdown');
  const commits4 = showdownCommits.get(h4);
  const pots4 = verifyShowdown('hand 4', r4, commits4);
  assert(pots4.length >= 2, `side pot created (${pots4.length} pots: ${pots4.map((p) => `${p.amount}@${p.eligible.length}p`).join(', ')})`);
  assert(pots4[0].eligible.length === 3, 'main pot contested 3-way');
  assert(pots4[1]?.eligible.length === 2, 'side pot contested only by the two big stacks');
  const shortId = commits4.reduce((a, b) => (a.committed < b.committed ? a : b)).playerId;
  assert(shortId === C.id, 'C (short stack) committed the least');
  assert(
    !pots4.slice(1).some((p) => p.eligible.includes(C.id)),
    'short stack is not eligible for the side pot',
  );

  console.log('\n— standing up & ledger audit —');
  invariantEnabled = false;
  await waitFor(() => clients.some((c) => c.latest && !c.latest.hand), 15000, 'hand 4 cleanup');
  const leaveBalances = {};
  const preLeaveStacks = {};
  for (const c of clients) {
    const seat = c.latest.seats.find((x) => x?.playerId === c.player.id);
    preLeaveStacks[c.player.id] = seat ? seat.stack : 0;
  }
  const noNewHand = !clients[0].latest.hand;
  for (const c of clients) {
    try {
      const r = await post('/api/games/poker/leave', { playerId: c.player.id });
      leaveBalances[c.player.id] = r.balance;
    } catch (err) {
      // busted players were auto-stood-up already
      assert(err.message.includes('not seated'), `${c.player.name} already off the table (busted)`);
    }
  }
  await waitFor(
    () => clients[0].latest.seats.every((s) => s === null),
    15000,
    'table to empty',
  );

  for (const c of clients) {
    const id = c.player.id;
    const txs = await get(`/api/players/${id}/transactions`);
    const pokerTxs = txs.filter((t) => t.game === 'poker');
    const net = pokerTxs.reduce((t, x) => t + x.amount, 0);
    const { balance } = await get(`/api/players/${id}`);
    assert(
      balance === 1000 + net,
      `${c.player.name}: wallet ${balance} = 1000 + net poker ledger ${net} (${pokerTxs.map((t) => t.amount).join(', ')})`,
    );
    if (noNewHand && leaveBalances[id] != null) {
      assert(
        leaveBalances[id] === 1000 - buyIns[id] + preLeaveStacks[id],
        `${c.player.name}: stand-up credited exact stack (${preLeaveStacks[id]}) → balance ${leaveBalances[id]}`,
      );
    }
    c.totalNet = net;
  }
  const grandNet = clients.reduce((t, c) => t + c.totalNet, 0);
  assert(grandNet === 0, `ledger balances: Σ(buy-ins) − Σ(cash-outs) = ${-grandNet} chips left on table (expect 0)`);

  for (const c of clients) {
    for (const h of [h1, h2, h3, h4]) {
      if (c.holes.has(h)) {
        assert(c.holeCounts.get(h) === 1 && c.holes.get(h).length === 2,
          `${c.player.name}: exactly one 2-card poker:hole for hand ${h}`);
      }
    }
  }

  assert(privacyViolations.length === 0,
    `no hole-card/deck leaks in any of the broadcasts (${privacyViolations.length} violations${privacyViolations.length ? ': ' + privacyViolations.slice(0, 3).join('; ') : ''})`);
  assert(invariantViolations.length === 0,
    `chip conservation held on every state (${invariantViolations.length} violations${invariantViolations.length ? ': ' + invariantViolations.slice(0, 3).join('; ') : ''})`);

  console.log(`\n${checks} checks, ${failures.length} failures`);
  if (failures.length) {
    console.error('FAILURES:\n - ' + failures.join('\n - '));
  }
  clients.forEach((c) => c.socket.disconnect());
  process.exit(failures.length ? 1 : 0);
}

main().catch((err) => {
  console.error('sim crashed:', err);
  process.exit(1);
});
