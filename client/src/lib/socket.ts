import { io, type Socket } from 'socket.io-client';
import { API_BASE, getToken } from '@/api/http';
import { sampleServerTime } from '@/lib/time';
import type {
  Ack,
  AnswerAck,
  MatchFinishedEvent,
  MatchPresenceEvent,
  MatchScoreEvent,
  MatchState,
  QueueStatus,
  RoomStatus,
  SessionReady,
  SocketErrorPayload,
} from '@/types';

/** Server → client events (CONTRACT §3.4). */
export interface ServerEvents {
  'session:ready': (payload: SessionReady) => void;
  'queue:status': (payload: QueueStatus) => void;
  'room:status': (payload: RoomStatus) => void;
  'match:state': (payload: MatchState) => void;
  'match:score': (payload: MatchScoreEvent) => void;
  'match:presence': (payload: MatchPresenceEvent) => void;
  'match:finished': (payload: MatchFinishedEvent) => void;
  error: (payload: SocketErrorPayload) => void;
}

/** Client → server events (CONTRACT §3.3). Every emit takes an ack. */
export interface ClientEvents {
  'queue:join': (payload: { categoryId?: string | null }, ack: (res: Ack<{ status: 'queued' | 'matched'; matchId?: string }>) => void) => void;
  'queue:leave': (payload: Record<string, never>, ack: (res: Ack<{ status: 'left' }>) => void) => void;
  'room:create': (payload: { categoryId?: string | null }, ack: (res: Ack<{ code: string; categoryId: string | null }>) => void) => void;
  'room:join': (payload: { code: string }, ack: (res: Ack<{ matchId: string }>) => void) => void;
  'room:cancel': (payload: Record<string, never>, ack: (res: Ack<{ cancelled: boolean }>) => void) => void;
  'match:join': (payload: { matchId: string }, ack: (res: Ack<{ state: MatchState }>) => void) => void;
  'match:answer': (
    payload: { matchId: string; questionIndex: number; optionIndex: number },
    ack: (res: Ack<AnswerAck>) => void,
  ) => void;
  'match:leave': (payload: { matchId: string }, ack: (res: Ack<{ left: boolean }>) => void) => void;
  'ping:time': (payload: Record<string, never>, ack: (res: Ack<{ serverTime: number }>) => void) => void;
}

export type AppSocket = Socket<ServerEvents, ClientEvents>;

let socket: AppSocket | null = null;

/** Lazily create the singleton. The token is read at connect time via `auth`. */
export function getSocket(): AppSocket {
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

export function connectSocket(): AppSocket {
  const s = getSocket();
  if (!s.connected) s.connect();
  return s;
}

export function disconnectSocket(): void {
  if (!socket) return;
  socket.disconnect();
}

/** Tear down entirely (used on logout so the next user gets a fresh handshake). */
export function resetSocket(): void {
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
  code: string;
  matchId?: string;
  constructor(error: SocketErrorPayload) {
    super(error.message || error.code);
    this.name = 'SocketRequestError';
    this.code = error.code;
    this.matchId = error.matchId;
  }
}

type AckOf<E extends keyof ClientEvents> = Parameters<Parameters<ClientEvents[E]>[1]>[0];
type OkOf<E extends keyof ClientEvents> = Extract<AckOf<E>, { ok: true }>;

export function emitWithAck<E extends keyof ClientEvents>(
  event: E,
  payload: Parameters<ClientEvents[E]>[0],
  timeoutMs = 8000,
): Promise<Omit<OkOf<E>, 'ok'>> {
  const s = getSocket();
  return new Promise((resolve, reject) => {
    if (!s.connected) {
      reject(new SocketRequestError({ code: 'DISCONNECTED', message: 'Not connected to the game server yet.' }));
      return;
    }
    const timer = window.setTimeout(() => {
      reject(new SocketRequestError({ code: 'TIMEOUT', message: 'The server did not respond in time.' }));
    }, timeoutMs);

    const ack = (res: AckOf<E>) => {
      window.clearTimeout(timer);
      if (res && (res as { ok: boolean }).ok) {
        resolve(res as unknown as Omit<OkOf<E>, 'ok'>);
      } else {
        const err = (res as { ok: false; error: SocketErrorPayload }).error ?? {
          code: 'INTERNAL_ERROR',
          message: 'Unexpected server response.',
        };
        reject(new SocketRequestError(err));
      }
    };
    // Typed emit: the generic tuple can't be spread safely in TS, so cast once here.
    (s.emit as unknown as (e: E, p: unknown, cb: typeof ack) => void)(event, payload, ack);
  });
}

export function isSocketError(err: unknown): err is SocketRequestError {
  return err instanceof SocketRequestError;
}
