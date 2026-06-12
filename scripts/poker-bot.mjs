// Throwaway UI-testing companion: sits one bot at the table and call/checks
// every turn (after a short delay) so a human in the browser has an opponent.
// Runs for ~90s, then stands up. Usage: node scripts/poker-bot.mjs
import { io } from 'socket.io-client';

const BASE = 'http://localhost:3001';
const post = async (path, body) => {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.status);
  return json;
};

const bot = await post('/api/players', { name: 'BotBob' });
await post('/api/games/poker/sit', { playerId: bot.id, buyIn: 500 });
console.log('BotBob seated with 500');

const socket = io(BASE);
socket.on('connect', () => {
  socket.emit('register', bot.id);
  socket.emit('poker:subscribe', bot.id);
});

const handled = new Set();
let acting = false;
socket.on('poker:state', async (s) => {
  if (!s.hand || s.hand.street === 'showdown' || s.hand.street === 'complete') return;
  const me = s.hand.players.find((p) => p.playerId === bot.id);
  if (!me || s.hand.actionSeat !== me.seat) return;
  const key = `${s.hand.id}:${s.hand.street}:${s.hand.currentBet}`;
  if (handled.has(key) || acting) return;
  handled.add(key);
  acting = true;
  await new Promise((r) => setTimeout(r, 2500)); // let the human watch
  const action = s.hand.currentBet > me.streetBet ? 'call' : 'check';
  try {
    await post('/api/games/poker/action', { playerId: bot.id, action });
    console.log('bot:', action, 'on', s.hand.street);
  } catch (err) {
    console.log('bot action failed:', err.message);
  }
  acting = false;
});

setTimeout(async () => {
  try {
    const r = await post('/api/games/poker/leave', { playerId: bot.id });
    console.log('bot left, balance', r.balance);
  } catch (err) {
    console.log('bot leave failed:', err.message);
  }
  process.exit(0);
}, 90000);
