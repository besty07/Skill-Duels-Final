import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { connectSocket, emitWithAck, getSocket, isSocketError, resetSocket } from '@/lib/socket';

export const SocketContext = createContext(null);

// Waits before reconnecting after the server refuses a handshake although the session is valid.
const REFUSED_RETRY_MS = [0, 2000, 5000];

export function SocketProvider({ children }) {
  const { status: authStatus, token, verifySession } = useAuth();
  const [status, setStatus] = useState('offline');
  const [attempts, setAttempts] = useState(0);
  const [session, setSession] = useState(null);
  const [activeMatchId, setActiveMatchId] = useState(null);
  const [queue, setQueue] = useState(null);
  const [room, setRoom] = useState(null);
  const socketRef = useRef(null);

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

    let refusals = 0;
    let retryTimer = null;
    let active = true;

    const onConnect = () => {
      refusals = 0;
      setStatus('connected');
      setAttempts(0);
    };
    const onDisconnect = (reason) => {
      // Explicit disconnects (logout) go offline; everything else will auto-reconnect.
      setStatus(reason === 'io client disconnect' ? 'offline' : 'reconnecting');
      // The server cut the connection (for example a sign-out elsewhere). Socket.IO does not
      // retry by itself here: sign out if the session ended, otherwise reconnect.
      if (reason === 'io server disconnect') {
        void verifySession().then((user) => {
          if (user) socket.connect();
        });
      }
    };
    const onConnectError = (err) => {
      if (err.message === 'UNAUTHORIZED') {
        setStatus('unauthorized');
        socket.disconnect();
        const delay = REFUSED_RETRY_MS[refusals];
        refusals += 1;
        // Signs out if the session ended. A refusal can also be passing (a sign-in in
        // progress, a database hiccup), so a valid session gets a few more attempts.
        void verifySession().then((user) => {
          if (!user || !active || delay === undefined) return;
          retryTimer = window.setTimeout(() => {
            setStatus('connecting');
            socket.connect();
          }, delay);
        });
        return;
      }
      setStatus((prev) => (prev === 'connected' ? 'reconnecting' : prev === 'offline' ? 'connecting' : prev));
      setAttempts((n) => n + 1);
    };
    const onSessionReady = (payload) => {
      setSession(payload);
      setActiveMatchId(payload.activeMatchId);
      setQueue(payload.queue ? { status: 'queued', categoryId: payload.queue.categoryId } : null);
      setRoom(payload.room ? { code: payload.room.code, status: 'waiting', categoryId: payload.room.categoryId } : null);
    };
    const onQueueStatus = (payload) => {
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
    const onRoomStatus = (payload) => {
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
    const onMatchState = (state) => {
      if (state.phase === 'finished' || (state.status !== 'active' && state.status !== 'pending')) {
        setActiveMatchId((prev) => (prev === state.matchId ? null : prev));
        return;
      }
      setActiveMatchId(state.matchId);
    };
    // The match is over wherever the user is (lobby, dashboard, another tab):
    // drop the global "rejoin" state so the lobby unlocks immediately.
    const onMatchFinished = (payload) => {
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
      active = false;
      if (retryTimer) window.clearTimeout(retryTimer);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
      socket.off('session:ready', onSessionReady);
      socket.off('queue:status', onQueueStatus);
      socket.off('room:status', onRoomStatus);
      socket.off('match:state', onMatchState);
      socket.off('match:finished', onMatchFinished);
    };
  }, [authStatus, token, verifySession]);

  // Fully reset the socket when the user signs out so a new login re-handshakes.
  useEffect(() => {
    if (authStatus === 'anonymous') resetSocket();
  }, [authStatus]);

  const joinQueue = useCallback(async (categoryId) => {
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

  const createRoom = useCallback(async (categoryId) => {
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

  const joinRoom = useCallback(async (code) => {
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

  const clearActiveMatch = useCallback((matchId) => {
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

  const value = useMemo(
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

export function useSocket() {
  const ctx = useContext(SocketContext);
  if (!ctx) throw new Error('useSocket must be used inside SocketProvider');
  return ctx;
}
