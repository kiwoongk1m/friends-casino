import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { usePlayer } from '../player.jsx';

// Display slots around the oval, index 0 = bottom center (always "you" when
// seated — the table rotates so your seat sits in front of you).
const SEAT_POSITIONS = [
  { left: '50%', top: '94%' },
  { left: '7%', top: '72%' },
  { left: '7%', top: '24%' },
  { left: '50%', top: '4%' },
  { left: '93%', top: '24%' },
  { left: '93%', top: '72%' },
];

const QUICK_BUYINS = [200, 500, 1000];
const STREET_LABEL = {
  preflop: 'Pre-flop',
  flop: 'Flop',
  turn: 'Turn',
  river: 'River',
  showdown: 'Showdown',
  complete: 'Hand over',
};

function Card({ card, small }) {
  const cls = small ? 'bj-card poker-card-sm' : 'bj-card';
  if (!card) return <div className={`${cls} bj-card-down`}>🂠</div>;
  const red = card.suit === '♥' || card.suit === '♦';
  return (
    <div className={`${cls} ${red ? 'bj-card-red' : ''}`}>
      <span className="bj-card-rank">{card.rank}</span>
      <span className="bj-card-suit">{card.suit}</span>
    </div>
  );
}

export default function Poker() {
  const { player, balance, setBalance, socket } = usePlayer();
  const [game, setGame] = useState(null); // latest server snapshot
  const [hole, setHole] = useState(null); // { handId, cards } — mine only
  const [buyInInput, setBuyInInput] = useState('500');
  const [raiseInput, setRaiseInput] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  // Subscribe to the shared table; the server is the only source of truth.
  useEffect(() => {
    if (!socket || !player) return;
    const onState = (s) =>
      setGame({
        ...s,
        turnEndsAt:
          s.hand?.turnEndsIn != null ? Date.now() + s.hand.turnEndsIn : null,
      });
    const onHole = (h) => setHole(h);
    socket.on('poker:state', onState);
    socket.on('poker:hole', onHole);
    socket.emit('poker:subscribe', player.id);
    return () => {
      socket.off('poker:state', onState);
      socket.off('poker:hole', onHole);
    };
  }, [socket, player?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Local clock for the turn countdown ring.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);

  const seats = game?.seats ?? [];
  const hand = game?.hand ?? null;
  const live =
    hand && hand.street !== 'showdown' && hand.street !== 'complete';
  const mySeat = seats.findIndex((s) => s?.playerId === player.id);
  const seated = mySeat !== -1;
  const sittingOut = seated && seats[mySeat]?.sittingOut;
  const waitlist = game?.waitlist ?? [];
  const myWaitlistPos = waitlist.findIndex((w) => w.playerId === player.id);
  const waitlisted = myWaitlistPos !== -1;
  const tableFull = seats.length > 0 && seats.every(Boolean);
  const myEntry = hand?.players.find((p) => p.playerId === player.id) ?? null;
  const myStack = seated ? seats[mySeat].stack : 0;
  const isMyTurn = live && myEntry && hand.actionSeat === myEntry.seat;
  const toCall = myEntry
    ? Math.min(hand.currentBet - myEntry.streetBet, myStack)
    : 0;
  const maxRaiseTo = myEntry ? myEntry.streetBet + myStack : 0;
  const minRaiseTo = hand ? Math.min(hand.minRaiseTo, maxRaiseTo) : 0;
  const canRaise = isMyTurn && maxRaiseTo > hand.currentBet;
  const myHole =
    hole && hand && hole.handId === hand.id ? hole.cards : null;
  const turnSeconds =
    game?.turnEndsAt != null
      ? Math.max(0, Math.ceil((game.turnEndsAt - now) / 1000))
      : null;

  // Default the raise box to the minimum legal raise each time it changes.
  useEffect(() => {
    if (isMyTurn) setRaiseInput(String(minRaiseTo));
  }, [hand?.id, hand?.street, hand?.currentBet, isMyTurn]); // eslint-disable-line react-hooks/exhaustive-deps

  async function call(fn) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const onSit = () =>
    call(async () => {
      const buyIn = Math.trunc(Number(buyInInput));
      const r = await api.pokerSit(player.id, buyIn);
      // Seated → balance is returned now; waitlisted → debited later (the
      // wallet updates via socket when a seat opens).
      if (r.balance != null) setBalance(r.balance);
    });

  const onLeave = () =>
    call(async () => {
      const r = await api.pokerLeave(player.id);
      if (r.balance != null) setBalance(r.balance);
    });

  const onSitOut = (next) => call(() => api.pokerSitOut(player.id, next));

  const onAction = (action, amount = null) =>
    call(() => api.pokerAction(player.id, action, amount));

  if (!game) {
    return (
      <div className="poker">
        <h1>♠️ Texas Hold'em</h1>
        <p className="muted">Connecting to the table…</p>
      </div>
    );
  }

  // Rotate seats so mine renders at the bottom.
  const rotation = seated ? mySeat : 0;

  return (
    <div className="poker">
      <h1>♠️ Texas Hold'em</h1>
      <p className="muted">
        Blinds {game.blinds.small}/{game.blinds.big} · buy-in {game.buyIn.min}–
        {game.buyIn.max} 🪙 · 6 seats
      </p>

      <div className="poker-table">
        {seats.map((s, i) => {
          const pos = SEAT_POSITIONS[(i - rotation + 6) % 6];
          const entry = hand?.players.find((p) => p.seat === i) ?? null;
          const isTurn = live && hand.actionSeat === i;
          const classes = [
            'poker-seat',
            isTurn ? 'poker-seat-turn' : '',
            entry?.folded ? 'poker-seat-folded' : '',
          ].join(' ');
          return (
            <div key={i} className={classes} style={pos}>
              {s ? (
                <>
                  <div className="poker-seat-name">
                    {hand?.dealerSeat === i && (
                      <span className="poker-dealer">D</span>
                    )}
                    {s.name}
                    {s.playerId === player.id && (
                      <span className="muted"> (you)</span>
                    )}
                    {s.disconnected && ' 🔌'}
                    {s.sittingOut && !s.disconnected && (
                      <span className="muted"> 💤</span>
                    )}
                  </div>
                  <div className="poker-seat-stack">
                    {s.stack.toLocaleString()} 🪙
                  </div>
                  {entry?.cards && (
                    <div className="poker-seat-cards">
                      {entry.cards.map((c, k) => (
                        <Card key={k} card={c} small />
                      ))}
                    </div>
                  )}
                  {entry?.folded && <div className="muted">folded</div>}
                  {entry?.allIn && !entry.folded && (
                    <div className="poker-allin">ALL-IN</div>
                  )}
                  {isTurn && turnSeconds != null && (
                    <div className="poker-timer">{turnSeconds}s</div>
                  )}
                  {entry && entry.streetBet > 0 && (
                    <div className="poker-chip-bet">{entry.streetBet}</div>
                  )}
                </>
              ) : (
                <div className="poker-seat-empty">empty</div>
              )}
            </div>
          );
        })}

        <div className="poker-center">
          {hand ? (
            <>
              <div className="poker-street">{STREET_LABEL[hand.street]}</div>
              <div className="poker-board">
                {hand.board.map((c, k) => (
                  <Card key={k} card={c} />
                ))}
                {hand.board.length === 0 && (
                  <span className="muted">— no community cards yet —</span>
                )}
              </div>
              <div className="poker-pot">
                Pot: {hand.pot.toLocaleString()} 🪙
              </div>
            </>
          ) : (
            <div className="muted">
              {seats.filter(Boolean).length < 2
                ? 'Waiting for at least 2 players…'
                : 'Next hand starting…'}
            </div>
          )}
        </div>
      </div>

      {game.lastResult && (
        <div className="poker-result">
          {game.lastResult.pots.map((pot, i) => (
            <div key={i}>
              {pot.winners.map((w) => (
                <span key={w.playerId} className="text-win">
                  {w.name} wins {w.amount.toLocaleString()} 🪙
                  {w.handName ? ` with ${w.handName}` : ' — everyone folded'}{' '}
                </span>
              ))}
            </div>
          ))}
          {game.lastResult.reveals.length > 0 && (
            <div className="poker-reveals">
              {game.lastResult.reveals.map((r) => (
                <span key={r.playerId} className="poker-reveal">
                  {r.name}: {r.cards.map((c) => c.rank + c.suit).join(' ')} (
                  {r.handName})
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="result-line">
        {error && <span className="text-lose">{error}</span>}
      </div>

      {waitlist.length > 0 && (
        <p className="muted poker-waitlist-line">
          ⏳ Waitlist: {waitlist.map((w) => w.name).join(', ')}
        </p>
      )}

      {!seated ? (
        waitlisted ? (
          <div className="poker-sit">
            <p className="poker-waitlist-status">
              ⏳ You're <strong>#{myWaitlistPos + 1}</strong> in line
              {waitlist.length > 1 ? ` of ${waitlist.length}` : ''}. You'll be
              seated automatically when a spot opens — no tokens are taken until
              then.
            </p>
            <button className="btn btn-small" onClick={onLeave} disabled={busy}>
              Leave queue
            </button>
          </div>
        ) : (
          <div className="poker-sit">
            <div className="bet-row">
              {QUICK_BUYINS.map((b) => (
                <button
                  key={b}
                  className={`btn btn-small ${Number(buyInInput) === b ? 'btn-active' : ''}`}
                  onClick={() => setBuyInInput(String(b))}
                  disabled={busy}
                >
                  {b}
                </button>
              ))}
            </div>
            <div className="poker-sit-form">
              <input
                type="number"
                min={game.buyIn.min}
                max={game.buyIn.max}
                value={buyInInput}
                onChange={(e) => setBuyInInput(e.target.value)}
                disabled={busy}
              />
              <button
                className="btn btn-spin"
                onClick={onSit}
                disabled={
                  busy || (balance !== null && balance < Number(buyInInput))
                }
              >
                {tableFull ? 'Join waitlist' : 'Sit down'}
              </button>
            </div>
            {balance !== null && balance < Number(buyInInput) && (
              <p className="muted">
                Not enough tokens — grab free tokens from the wallet up top.
              </p>
            )}
          </div>
        )
      ) : (
        <div className="poker-controls">
          {myHole && myEntry && !myEntry.folded && (
            <div className="poker-my-cards">
              {myHole.map((c, k) => (
                <Card key={k} card={c} />
              ))}
            </div>
          )}

          {isMyTurn ? (
            <div className="poker-actions">
              <button
                className="btn btn-fold"
                onClick={() => onAction('fold')}
                disabled={busy}
              >
                Fold
              </button>
              {toCall <= 0 ? (
                <button
                  className="btn"
                  onClick={() => onAction('check')}
                  disabled={busy}
                >
                  Check
                </button>
              ) : (
                <button
                  className="btn"
                  onClick={() => onAction('call')}
                  disabled={busy}
                >
                  Call {toCall.toLocaleString()}
                </button>
              )}
              {canRaise && (
                <div className="poker-raise">
                  <input
                    type="range"
                    min={minRaiseTo}
                    max={maxRaiseTo}
                    value={raiseInput}
                    onChange={(e) => setRaiseInput(e.target.value)}
                    disabled={busy}
                  />
                  <input
                    type="number"
                    min={minRaiseTo}
                    max={maxRaiseTo}
                    value={raiseInput}
                    onChange={(e) => setRaiseInput(e.target.value)}
                    disabled={busy}
                  />
                  <button
                    className="btn btn-spin"
                    onClick={() => onAction('raise', Math.trunc(Number(raiseInput)))}
                    disabled={busy}
                  >
                    {hand.currentBet === 0 ? 'Bet' : 'Raise to'} {raiseInput}
                  </button>
                  <button
                    className="btn btn-allin"
                    onClick={() => onAction('allin')}
                    disabled={busy}
                  >
                    All-in {maxRaiseTo.toLocaleString()}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <p className="muted">
              {live
                ? myEntry && !myEntry.folded
                  ? 'Waiting for your turn…'
                  : 'Hand in progress — you’ll be dealt in next hand.'
                : 'Waiting for the next hand…'}
            </p>
          )}

          <div className="poker-seat-controls">
            {sittingOut ? (
              <>
                <span className="muted">💤 Sitting out — you'll skip hands. </span>
                <button
                  className="btn btn-small"
                  onClick={() => onSitOut(false)}
                  disabled={busy}
                >
                  I'm back
                </button>
              </>
            ) : (
              <button
                className="btn btn-small"
                onClick={() => onSitOut(true)}
                disabled={busy}
                title="Keep your seat and stack but sit out the next hands"
              >
                Sit out
              </button>
            )}
            <button className="btn btn-small" onClick={onLeave} disabled={busy}>
              Stand up{myStack > 0 && ` (+${myStack.toLocaleString()} 🪙)`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
