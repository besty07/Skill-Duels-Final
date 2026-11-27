import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '@/context/AuthContext';
import { connectSocket, emitWithAck, getSocket, isSocketError, resetSocket, type AppSocket } from '@/lib/socket';
import type { QueueStatus, RoomStatus, SessionReady } from '@/types';

export type ConnectionStatus = 'offline' | 'connecting' | 'connected' | 'reconnecting' | 'unauthorized';

export interface SocketContextValue {
  socket: AppSocket | null;
  status: ConnectionStatus;
  /** Number of reconnection attempts since the last successful connect. */
  attempts: number;
  session: SessionReady | null;
  /** Match the server says this user is currently in (persists across reloads). */
  activeMatchId: string | null;
  queue: QueueStatus | null;
  room: RoomStatus | null;
  joinQueue: (categoryId: string | null) => Promise<{ status: 'queued' | 'matched'; matchId?: string }>;
  leaveQueue: () => Promise<void>;
  createRoom: (categoryId: string | null) => Promise<{ code: string; categoryId: string | null }>;
  joinRoom: (code: string) => Promise<{ matchId: string }>;
  cancelRoom: () => Promise<void>;
  /** Called by the battle screen once a match result has been acknowledged by the user. */
  clearActiveMatch: (matchId: string) => void;
  reconnectNow: () => void;
}

export const SocketContext = createContext<SocketContextValue | null>(null);

export function SocketProvider({ children }: { children: ReactNode }) {
  const { status: authStatus, token } = useAuth();
  const [status, setStatus] = useState<ConnectionStatus>('offline');
  const [attempts, setAttempts] = useState(0);
  const [session, setSession] = useState<SessionReady | null>(null);
  const [activeMatchId, setActiveMatchId] = useState<string | null>(null);
  const [queue, setQueue] = useState<QueueStatus | null>(null);
  const [room, setRoom] = useState<RoomStatus | null>(null);
  const socketRef = useRef<AppSocket | null>(null);

  useEffect(() => {
    if (authStatus !== 'authenticated' || !token) {
      socketRef.current = null;
      setStatus('offline');
      setSession(null);
      setActiveMatchId(null);
      setQueue(null);
      setRoom(null);
      return;
    }

    const socket = getSocket();
    socketRef.current = socket;

    const onConnect = () => {
      setStatus('connected');
      setAttempts(0);
    };
    const onDisconnect = (reason: string) => {
      // Explicit disconnects (logout) go offline; everything else will auto-reconnect.
      setStatus(reason === 'io client disconnect' ? 'offline' : 'reconnecting');
    };
    const onConnectError = (err: Error) => {
      if (err.message === 'UNAUTHORIZED') {
        setStatus('unauthorized');
        socket.disconnect();
        return;
      }
      setStatus((prev) => (prev === 'connected' ? 'reconnecting' : prev === 'offline' ? 'connecting' : prev));
      setAttempts((n) => n + 1);
    };
    const onSessionReady = (payload: SessionReady) => {
      setSession(payload);
      setActiveMatchId(payload.activeMatchId);
      setQueue(payload.queue ? { status: 'queued', categoryId: payload.queue.categoryId } : null);
      setRoom(payload.room ? { code: payload.room.code, status: 'waiting', categoryId: payload.room.categoryId } : null);
    };
    const onQueueStatus = (payload: QueueStatus) => {
      if (payload.status === 'matched') {
        setQueue(null);
        if (payload.matchId) setActiveMatchId(payload.matchId);
      } else if (payload.status === 'left') {
        setQueue(null);
      } else {
        setQueue(payload);
        setRoom(null);
      }
    };
    const onRoomStatus = (payload: RoomStatus) => {
      if (payload.status === 'started') {
        setRoom(null);
        if (payload.matchId) setActiveMatchId(payload.matchId);
      } else if (payload.status === 'waiting') {
        setRoom(payload);
        setQueue(null);
      } else {
        // cancelled / expired: keep the last status briefly visible so the lobby can explain why.
        setRoom(payload);
      }
    };
    const onMatchState = (state: { matchId: string; status: string; phase?: string }) => {
      if (state.phase === 'finished' || (state.status !== 'active' && state.status !== 'pending')) {
        setActiveMatchId((prev) => (prev === state.matchId ? null : prev));
        return;
      }
      setActiveMatchId(state.matchId);
    };
    // The match is over wherever the user is (lobby, dashboard, another tab):
    // drop the global "rejoin" state so the lobby unlocks immediately.
    const onMatchFinished = (payload: { matchId: string }) => {
      setActiveMatchId((prev) => (prev === payload.matchId ? null : prev));
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    socket.on('session:ready', onSessionReady);
    socket.on('queue:status', onQueueStatus);
    socket.on('room:status', onRoomStatus);
    socket.on('match:state', onMatchState);
    socket.on('match:finished', onMatchFinished);

    setStatus(socket.connected ? 'connected' : 'connecting');
    connectSocket();

    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off('session:ready', onSessionReady);
      socket.off('queue:status', onQueueStatus);
      socket.off('room:status', onRoomStatus);
      socket.off('match:state', onMatchState);
      socket.off('match:finished', onMatchFinished);
    };
  }, [authStatus, token]);

  // Fully reset the socket when the user signs out so a new login re-handshakes.
  useEffect(() => {
    if (authStatus === 'anonymous') resetSocket();
  }, [authStatus]);

  const joinQueue = useCallback(async (categoryId: string | null) => {
    try {
      const res = await emitWithAck('queue:join', { categoryId });
      if (res.status === 'matched' && res.matchId) {
        setQueue(null);
        setActiveMatchId(res.matchId);
      } else {
        setQueue({ status: 'queued', categoryId, queuedAt: Date.now() });
        setRoom(null);
      }
      return res;
    } catch (err) {
      if (isSocketError(err) && err.code === 'ALREADY_IN_MATCH' && err.matchId) setActiveMatchId(err.matchId);
      throw err;
    }
  }, []);

  const leaveQueue = useCallback(async () => {
    try {
      await emitWithAck('queue:leave', {});
    } finally {
      setQueue(null);
    }
  }, []);

  const createRoom = useCallback(async (categoryId: string | null) => {
    try {
      const res = await emitWithAck('room:create', { categoryId });
      setRoom({ code: res.code, status: 'waiting', categoryId: res.categoryId });
      setQueue(null);
      return res;
    } catch (err) {
      if (isSocketError(err) && err.code === 'ALREADY_IN_MATCH' && err.matchId) setActiveMatchId(err.matchId);
      throw err;
    }
  }, []);

  const joinRoom = useCallback(async (code: string) => {
    try {
      const res = await emitWithAck('room:join', { code: code.trim().toUpperCase() });
      setActiveMatchId(res.matchId);
      setRoom(null);
      setQueue(null);
      return res;
    } catch (err) {
      if (isSocketError(err) && err.code === 'ALREADY_IN_MATCH' && err.matchId) setActiveMatchId(err.matchId);
      throw err;
    }
  }, []);

  const cancelRoom = useCallback(async () => {
    try {
      await emitWithAck('room:cancel', {});
    } finally {
      setRoom(null);
    }
  }, []);

  const clearActiveMatch = useCallback((matchId: string) => {
    setActiveMatchId((current) => (current === matchId ? null : current));
  }, []);

  const reconnectNow = useCallback(() => {
    const s = socketRef.current;
    if (!s) return;
    if (!s.connected) {
      setStatus('connecting');
      s.connect();
    }
  }, []);

  const value = useMemo<SocketContextValue>(
    () => ({
      socket: socketRef.current,
      status,
      attempts,
      session,
      activeMatchId,
      queue,
      room,
      joinQueue,
      leaveQueue,
      createRoom,
      joinRoom,
      cancelRoom,
      clearActiveMatch,
      reconnectNow,
    }),
    [status, attempts, session, activeMatchId, queue, room, joinQueue, leaveQueue, createRoom, joinRoom, cancelRoom, clearActiveMatch, reconnectNow],
  );

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
}

export function useSocket(): SocketContextValue {
  const ctx = useContext(SocketContext);
  if (!ctx) throw new Error('useSocket must be used inside SocketProvider');
  return ctx;
}
