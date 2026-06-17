// In production the client and server live on different origins (e.g. client on
// Vercel, server on Render). VITE_API_URL points at the server. Left empty in
// dev so requests stay same-origin and go through the Vite proxy.
const BASE = import.meta.env.VITE_API_URL ?? '';

async function request(path, options = {}) {
  const res = await fetch(BASE + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return body;
}

export const api = {
  createPlayer: (name) =>
    request('/api/players', { method: 'POST', body: JSON.stringify({ name }) }),
  getPlayer: (id) => request(`/api/players/${id}`),
  claim: (id) => request(`/api/players/${id}/claim`, { method: 'POST' }),
  claimDaily: (id) => request(`/api/players/${id}/daily`, { method: 'POST' }),
  getTransactions: (id) => request(`/api/players/${id}/transactions`),
  spinSlots: (playerId, bet) =>
    request('/api/games/slots/spin', {
      method: 'POST',
      body: JSON.stringify({ playerId, bet }),
    }),
  slotsPickState: (playerId) => request(`/api/games/slots/pick/${playerId}`),
  slotsPickChoose: (playerId, boxIndex) =>
    request('/api/games/slots/pick/choose', {
      method: 'POST',
      body: JSON.stringify({ playerId, boxIndex }),
    }),
  dropPlinko: (playerId, bet) =>
    request('/api/games/plinko/drop', {
      method: 'POST',
      body: JSON.stringify({ playerId, bet }),
    }),
  blackjackDeal: (playerId, bet) =>
    request('/api/games/blackjack/deal', {
      method: 'POST',
      body: JSON.stringify({ playerId, bet }),
    }),
  blackjackAction: (action, playerId) =>
    request(`/api/games/blackjack/${action}`, {
      method: 'POST',
      body: JSON.stringify({ playerId }),
    }),
  blackjackState: (playerId) => request(`/api/games/blackjack/state/${playerId}`),
  crashBet: (playerId, bet, autoCashout = null) =>
    request('/api/games/crash/bet', {
      method: 'POST',
      body: JSON.stringify({ playerId, bet, autoCashout }),
    }),
  crashCashout: (playerId) =>
    request('/api/games/crash/cashout', {
      method: 'POST',
      body: JSON.stringify({ playerId }),
    }),
  pokerSit: (playerId, buyIn) =>
    request('/api/games/poker/sit', {
      method: 'POST',
      body: JSON.stringify({ playerId, buyIn }),
    }),
  pokerLeave: (playerId) =>
    request('/api/games/poker/leave', {
      method: 'POST',
      body: JSON.stringify({ playerId }),
    }),
  pokerAction: (playerId, action, amount = null) =>
    request('/api/games/poker/action', {
      method: 'POST',
      body: JSON.stringify({ playerId, action, amount }),
    }),
  pokerSitOut: (playerId, sitOut) =>
    request('/api/games/poker/sitout', {
      method: 'POST',
      body: JSON.stringify({ playerId, sitOut }),
    }),
};
