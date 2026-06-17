import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { io } from 'socket.io-client';
import { api } from './api.js';

const PlayerContext = createContext(null);

export function usePlayer() {
  return useContext(PlayerContext);
}

const STORAGE_KEY = 'casino:playerId';

export function PlayerProvider({ children }) {
  const [player, setPlayer] = useState(null); // { id, name }
  const [balance, setBalance] = useState(null);
  const [daily, setDaily] = useState(null); // { available, amount, streakDays, nextAvailableAt }
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [socket, setSocket] = useState(null); // exposed so game pages can subscribe
  const socketRef = useRef(null);

  // Restore identity from localStorage on first load.
  useEffect(() => {
    const id = localStorage.getItem(STORAGE_KEY);
    if (!id) {
      setLoading(false);
      return;
    }
    api
      .getPlayer(id)
      .then((p) => {
        setPlayer({ id: p.id, name: p.name });
        setBalance(p.balance);
        setDaily(p.daily ?? null);
      })
      .catch(() => localStorage.removeItem(STORAGE_KEY))
      .finally(() => setLoading(false));
  }, []);

  // Socket lifecycle: connect once we know who we are.
  useEffect(() => {
    if (!player) return;
    // In dev VITE_API_URL is unset → io(undefined) connects same-origin and is
    // proxied to the server by Vite. In production it points at the server host.
    const socket = io(import.meta.env.VITE_API_URL || undefined);
    socketRef.current = socket;
    setSocket(socket);
    socket.on('connect', () => {
      setConnected(true);
      socket.emit('register', player.id);
    });
    socket.on('disconnect', () => setConnected(false));
    socket.on('wallet:update', ({ balance }) => setBalance(balance));
    return () => {
      socket.disconnect();
      socketRef.current = null;
      setSocket(null);
    };
  }, [player?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function join(name) {
    const p = await api.createPlayer(name);
    localStorage.setItem(STORAGE_KEY, p.id);
    setPlayer({ id: p.id, name: p.name });
    setBalance(p.balance);
    setDaily(p.daily ?? null);
  }

  async function claim() {
    const { balance } = await api.claim(player.id);
    setBalance(balance);
  }

  async function claimDaily() {
    const res = await api.claimDaily(player.id);
    setBalance(res.balance);
    setDaily({
      available: false,
      amount: res.claimed,
      streakDays: res.streakDays,
      nextAvailableAt: res.nextAvailableAt,
    });
    return res;
  }

  const value = {
    player,
    balance,
    setBalance,
    daily,
    loading,
    connected,
    socket,
    join,
    claim,
    claimDaily,
  };

  return (
    <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>
  );
}
