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
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [lastHeartbeat, setLastHeartbeat] = useState(null);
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
      })
      .catch(() => localStorage.removeItem(STORAGE_KEY))
      .finally(() => setLoading(false));
  }, []);

  // Socket lifecycle: connect once we know who we are.
  useEffect(() => {
    if (!player) return;
    const socket = io(); // same origin, proxied to the server by Vite
    socketRef.current = socket;
    setSocket(socket);
    socket.on('connect', () => {
      setConnected(true);
      socket.emit('register', player.id);
    });
    socket.on('disconnect', () => setConnected(false));
    socket.on('wallet:update', ({ balance }) => setBalance(balance));
    socket.on('server:heartbeat', ({ ts }) => setLastHeartbeat(ts));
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
  }

  async function claim() {
    const { balance } = await api.claim(player.id);
    setBalance(balance);
  }

  const value = {
    player,
    balance,
    setBalance,
    loading,
    connected,
    lastHeartbeat,
    socket,
    join,
    claim,
  };

  return (
    <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>
  );
}
