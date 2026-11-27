'use strict';

const { Server } = require('socket.io');
const { AppError } = require('../utils/errors');
const { isObjectId } = require('../middleware/validate');

// Grace period before a fully disconnected user is dropped from queue / room (page refresh friendly).
const OFFLINE_GRACE_MS = 3000;

function createIo({ httpServer, config }) {
  return new Server(httpServer, {
    cors: { origin: config.clientOrigins, credentials: true },
    pingInterval: 10000,
    pingTimeout: 20000,
    maxHttpBufferSize: 64 * 1024, // payloads are tiny; reject anything larger
  });
}

function registerSocketHandlers({ io, logger, authService, engine, matchmaking, presence }) {
  const offlineTimers = new Map(); // userId -> timeout

  io.use(async (socket, next) => {
    try {
      // Token only from the handshake `auth` payload or an Authorization header — never the
      // query string (which ends up in proxy/access logs).
      const token = socket.handshake.auth?.token
        || (socket.handshake.headers?.authorization || '').replace(/^Bearer\s+/i, '');
      const user = token ? await authService.authenticateToken(token) : null;
      if (!user) return next(new Error('UNAUTHORIZED'));
      socket.data.user = user;
      socket.data.userId = user._id.toString();
      return next();
    } catch (err) {
      logger.error('socket auth error', err);
      return next(new Error('UNAUTHORIZED'));
    }
  });

  const errorPayload = (err) => {
    if (err instanceof AppError) {
      const error = { code: err.code, message: err.message };
      if (err.matchId) error.matchId = err.matchId;
      if (err.details) error.details = err.details;
      return error;
    }
    logger.error('socket handler error', err);
    return { code: 'INTERNAL_ERROR', message: 'Unexpected server error' };
  };

  // Wraps a handler so it always acks `{ok:true,...}` / `{ok:false,error}` and never throws.
  const handle = (socket, event, fn) => {
    socket.on(event, async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : null;
      try {
        const result = await fn(payload && typeof payload === 'object' ? payload : {});
        if (reply) reply({ ok: true, ...(result || {}) });
      } catch (err) {
        const error = errorPayload(err);
        if (reply) reply({ ok: false, error });
        else socket.emit('error', error);
      }
    });
  };

  io.on('connection', async (socket) => {
    const user = socket.data.user;
    const userId = socket.data.userId;
    socket.join(`user:${userId}`);
    presence.add(userId, socket.id);
    if (offlineTimers.has(userId)) {
      clearTimeout(offlineTimers.get(userId));
      offlineTimers.delete(userId);
    }
    logger.debug(`socket connected ${socket.id} user=${user.username}`);

    // ---- reconnect recovery
    const activeMatchId = engine.activeMatchFor(userId);
    const info = matchmaking.infoFor(userId);
    socket.emit('session:ready', {
      userId,
      username: user.username,
      serverTime: Date.now(),
      activeMatchId,
      queue: info.queue,
      room: info.room,
    });
    if (activeMatchId) {
      try {
        const state = await engine.attach({ matchId: activeMatchId, userId });
        socket.emit('match:state', state);
      } catch (err) {
        logger.warn(`could not reattach ${user.username} to ${activeMatchId}: ${err.message}`);
      }
    }

    // ---- matchmaking
    handle(socket, 'queue:join', (p) => matchmaking.joinQueue(user, p.categoryId ?? null));
    handle(socket, 'queue:leave', () => {
      const left = matchmaking.leaveQueue(userId);
      return { status: 'left', wasQueued: left };
    });
    handle(socket, 'room:create', (p) => matchmaking.createRoom(user, p.categoryId ?? null));
    handle(socket, 'room:join', (p) => matchmaking.joinRoom(user, p.code));
    handle(socket, 'room:cancel', () => ({ cancelled: matchmaking.cancelRoom(userId, 'cancelled') }));

    // ---- match
    handle(socket, 'match:join', async (p) => {
      if (!isObjectId(p.matchId)) throw new AppError(400, 'VALIDATION_ERROR', 'matchId is required');
      const state = await engine.attach({ matchId: p.matchId, userId });
      socket.emit('match:state', state);
      return { state };
    });
    handle(socket, 'match:answer', (p) => {
      if (!isObjectId(p.matchId)) throw new AppError(400, 'VALIDATION_ERROR', 'matchId is required');
      // No coercion: `null`, `""`, `true`, `[]` must be rejected, not turned into option 0.
      return engine.submitAnswer({ matchId: p.matchId, userId, questionIndex: p.questionIndex, optionIndex: p.optionIndex });
    });
    handle(socket, 'match:leave', (p) => {
      if (!isObjectId(p.matchId)) throw new AppError(400, 'VALIDATION_ERROR', 'matchId is required');
      return engine.forfeit({ matchId: p.matchId, userId });
    });
    handle(socket, 'ping:time', () => ({ serverTime: Date.now() }));

    socket.on('disconnect', (reason) => {
      const remaining = presence.remove(userId, socket.id);
      logger.debug(`socket disconnected ${socket.id} user=${user.username} (${reason}); remaining=${remaining}`);
      if (remaining > 0) return;
      engine.setConnected(userId, false);
      const t = setTimeout(() => {
        offlineTimers.delete(userId);
        if (!presence.isOnline(userId)) matchmaking.dropUser(userId);
      }, OFFLINE_GRACE_MS);
      if (t.unref) t.unref();
      offlineTimers.set(userId, t);
    });
  });

  const shutdown = () => {
    for (const t of offlineTimers.values()) clearTimeout(t);
    offlineTimers.clear();
  };

  return { io, shutdown };
}

module.exports = { createIo, registerSocketHandlers, OFFLINE_GRACE_MS };
