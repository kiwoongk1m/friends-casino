import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import './index.css';
import { PlayerProvider } from './player.jsx';
import App from './App.jsx';
import Lobby from './pages/Lobby.jsx';
import Slots from './pages/Slots.jsx';
import Poker from './pages/Poker.jsx';
import Blackjack from './pages/Blackjack.jsx';
import Plinko from './pages/Plinko.jsx';
import Crash from './pages/Crash.jsx';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <PlayerProvider>
        <Routes>
          <Route element={<App />}>
            <Route index element={<Lobby />} />
            <Route path="slots" element={<Slots />} />
            <Route path="poker" element={<Poker />} />
            <Route path="blackjack" element={<Blackjack />} />
            <Route path="plinko" element={<Plinko />} />
            <Route path="crash" element={<Crash />} />
          </Route>
        </Routes>
      </PlayerProvider>
    </BrowserRouter>
  </StrictMode>,
);
