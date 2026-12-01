import { Link } from 'react-router-dom';
import { Wifi, WifiOff } from 'lucide-react';
import { useSocket } from '@/context/SocketContext';

/**
 * Compact live-connection indicator for the top bar. The wrapper is a
 * persistent status region so changes (lost / restored) are announced once.
 */
export function ConnectionStatus() {
  const { status, attempts, reconnectNow } = useSocket();

  let body = null;
  if (status === 'connected') {
    body = (
      <span className="tag tag-success" title="Live connection to the game server">
        <span className="dot dot-live" aria-hidden="true" />
        Live
      </span>
    );
  } else if (status === 'unauthorized') {
    body = (
      <Link to="/login" className="tag tag-error tag-action" title="Sign in again">
        <WifiOff size={12} aria-hidden="true" />
        Session expired — sign in
      </Link>
    );
  } else if (status !== 'offline') {
    const label = status === 'connecting' ? 'Connecting' : `Reconnecting${attempts > 1 ? ` (attempt ${attempts})` : ''}`;
    body = (
      <button type="button" className="tag tag-error tag-action" onClick={reconnectNow} title="Retry now">
        {status === 'connecting' ? <Wifi size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />}
        {label}…<span className="visually-hidden"> Retry connection</span>
      </button>
    );
  }

  return (
    <div role="status" aria-live="polite" aria-atomic="true" className="connection-status" data-testid="connection-status" data-status={status}>
      {body}
    </div>
  );
}
