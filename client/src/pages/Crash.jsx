import Placeholder from './Placeholder.jsx';
import { usePlayer } from '../player.jsx';

export default function Crash() {
  const { connected, lastHeartbeat } = usePlayer();

  return (
    <Placeholder icon="📈" title="Crash">
      <p>
        Planned: a shared multiplier rises in real time for everyone watching;
        cash out before it busts. Rounds will be broadcast over the same
        Socket.IO pipe shown live below.
      </p>
      <div className="heartbeat-box">
        <div>
          Real-time link:{' '}
          <strong className={connected ? 'text-win' : 'text-lose'}>
            {connected ? 'CONNECTED' : 'OFFLINE'}
          </strong>
        </div>
        <div>
          Last server heartbeat:{' '}
          <strong>
            {lastHeartbeat
              ? new Date(lastHeartbeat).toLocaleTimeString()
              : 'waiting…'}
          </strong>{' '}
          <span className="muted">(server pushes every 3s)</span>
        </div>
      </div>
    </Placeholder>
  );
}
