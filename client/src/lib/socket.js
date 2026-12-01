import { io } from 'socket.io-client';
import { API_BASE, getToken } from '@/api/http';
import { sampleServerTime } from '@/lib/time';

let socket = null;

/** Lazily create the singleton. The token is read at connect time via `auth`. */
export function getSocket() {
  if (socket) return socket;
  const url = API_BASE || undefined; // undefined = same origin
  socket = io(url, {
    autoConnect: false,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5000,
    timeout: 10000,
    auth: (cb) => cb({ token: getToken() ?? '' }),
  });

  socket.on('session:ready', (p) => sampleServerTime(p.serverTime));
  socket.on('match:state', (p) => sampleServerTime(p.serverTime));
  socket.on('match:score', (p) => sampleServerTime(p.serverTime));
  socket.on('match:presence', (p) => sampleServerTime(p.serverTime));
  return socket;
}

export function connectSocket() {
  const s = getSocket();
  if (!s.connected) s.connect();
  return s;
}

export function disconnectSocket() {
  if (!socket) return;
  socket.disconnect();
}

/** Tear down entirely (used on logout so the next user gets a fresh handshake). */
export function resetSocket() {
  if (!socket) return;
  socket.removeAllListeners();
  socket.disconnect();
  socket = null;
}

/**
 * Promise wrapper around emit-with-ack. Rejects with a SocketRequestError that
 * carries the server's error code so callers can branch on it.
 */
export class SocketRequestError extends Error {
  code;
  matchId;
  constructor(error) {
    super(error.message || error.code);
    this.name = 'SocketRequestError';
    this.code = error.code;
    this.matchId = error.matchId;
  }
}

export function emitWithAck(
  event,
  payload,
  timeoutMs = 8000,
) {
  const s = getSocket();
  return new Promise((resolve, reject) => {
    if (!s.connected) {
      reject(new SocketRequestError({ code: 'DISCONNECTED', message: 'Not connected to the game server yet.' }));
      return;
    }
    const timer = window.setTimeout(() => {
      reject(new SocketRequestError({ code: 'TIMEOUT', message: 'The server did not respond in time.' }));
    }, timeoutMs);

    const ack = (res) => {
      window.clearTimeout(timer);
      if (res && res.ok) {
        resolve(res);
      } else {
        const err = res.error ?? {
          code: 'INTERNAL_ERROR',
          message: 'Unexpected server response.',
        };
        reject(new SocketRequestError(err));
      }
    };
    s.emit(event, payload, ack);
  });
}

export function isSocketError(err) {
  return err instanceof SocketRequestError;
}
