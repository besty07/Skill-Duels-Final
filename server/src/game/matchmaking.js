'use strict';

const crypto = require('crypto');
const { Category } = require('../models');
const { questionService } = require('../services/questionService');
const { AppError } = require('../utils/errors');
const { isObjectId } = require('../middleware/validate');

const socketError = (code, message, extra) => {
  const err = new AppError(400, code, message);
  if (extra) Object.assign(err, extra);
  return err;
};

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const genCode = () => {
  const bytes = crypto.randomBytes(6);
  let s = '';
  for (let i = 0; i < 6; i += 1) s += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  return s;
};

/**
 * Queue + private-room matchmaking. Membership is per user (not per socket).
 */
function createMatchmaking({ config, io, logger, engine, presence }) {
  const queue = new Map(); // userId -> entry
  const rooms = new Map(); // code -> room
  const userRoom = new Map(); // userId -> code
  const inFlight = new Set(); // userIds with a queue:join / room:create / room:join in progress

  // Serialises concurrent matchmaking calls per user (two tabs clicking at once must not
  // produce two matches). The reservation is held across every await in the handler.
  async function withUserLock(user, fn) {
    const uid = user._id.toString();
    if (inFlight.has(uid)) throw socketError('ALREADY_QUEUED', 'Another matchmaking request is already in progress');
    inFlight.add(uid);
    try {
      return await fn(uid);
    } finally {
      inFlight.delete(uid);
    }
  }

  const emitUser = (userId, event, payload) => io.to(`user:${userId}`).emit(event, payload);

  async function resolveCategory(categoryId) {
    if (categoryId === undefined || categoryId === null || categoryId === '') return null;
    if (!isObjectId(categoryId)) throw socketError('VALIDATION_ERROR', 'categoryId must be a valid id');
    const category = await Category.findOne({ _id: categoryId, isActive: true }).lean();
    if (!category) throw socketError('NOT_FOUND', 'Category not found');
    const count = await questionService.activeCount(category._id);
    if (!count) throw socketError('NO_QUESTIONS', `${category.name} has no active questions yet`);
    return category._id.toString();
  }

  async function ensurePlayable(categoryId) {
    if (categoryId) return;
    const any = await questionService.randomPlayableCategory();
    if (!any) throw socketError('NO_QUESTIONS', 'No category has questions yet. Ask an admin to add some.');
  }

  function assertFree(user) {
    const uid = user._id.toString();
    const active = engine.activeMatchFor(uid);
    if (active) throw socketError('ALREADY_IN_MATCH', 'You are already in a match', { matchId: active });
    if (engine.isBusy(uid)) throw socketError('ALREADY_IN_MATCH', 'Your match is being created');
  }

  const compatible = (a, b) => a === null || b === null || a === b;

  async function startMatch(entryA, entryB, mode) {
    const categoryId = entryA.categoryId || entryB.categoryId || null;
    try {
      const live = await engine.createMatch({ users: [entryA.user, entryB.user], categoryId, mode });
      return live;
    } catch (err) {
      logger.error('failed to create match', err);
      throw err;
    }
  }

  // ------------------------------------------------------------------ queue
  const joinQueue = (user, categoryIdRaw) => withUserLock(user, (uid) => joinQueueLocked(user, uid, categoryIdRaw));

  async function joinQueueLocked(user, uid, categoryIdRaw) {
    assertFree(user);
    const categoryId = await resolveCategory(categoryIdRaw);
    await ensurePlayable(categoryId);
    cancelRoom(uid, 'cancelled');

    if (queue.has(uid)) {
      throw socketError('ALREADY_QUEUED', 'You are already waiting in the queue (leave it first to change category)');
    }

    const entry = { userId: uid, user, categoryId, queuedAt: Date.now() };
    let partner = null;
    for (const candidate of queue.values()) {
      if (candidate.userId !== uid
        && !engine.isBusy(candidate.userId)
        && (!presence || presence.isOnline(candidate.userId)) // offline users (grace period) are not matchable
        && compatible(candidate.categoryId, categoryId)) {
        partner = candidate;
        break;
      }
    }

    if (!partner) {
      queue.set(uid, entry);
      emitUser(uid, 'queue:status', { status: 'queued', categoryId, queuedAt: entry.queuedAt });
      return { status: 'queued', categoryId };
    }

    queue.delete(partner.userId);
    let live;
    try {
      live = await startMatch(partner, entry, 'queue');
    } catch (err) {
      // Put the waiting partner back so their lobby keeps searching (RT-4); the caller gets the error ack.
      if (!queue.has(partner.userId) && !engine.activeMatchFor(partner.userId)) {
        queue.set(partner.userId, partner);
        emitUser(partner.userId, 'queue:status', { status: 'queued', categoryId: partner.categoryId, queuedAt: partner.queuedAt });
      }
      throw err;
    }
    const matchedAt = Date.now();
    emitUser(partner.userId, 'queue:status', { status: 'matched', categoryId: live.categoryId, queuedAt: partner.queuedAt, matchId: live.id, matchedAt });
    emitUser(uid, 'queue:status', { status: 'matched', categoryId: live.categoryId, queuedAt: entry.queuedAt, matchId: live.id, matchedAt });
    return { status: 'matched', matchId: live.id, categoryId: live.categoryId };
  }

  function leaveQueue(userId, { silent = false } = {}) {
    const entry = queue.get(userId);
    if (!entry) return false;
    queue.delete(userId);
    if (!silent) emitUser(userId, 'queue:status', { status: 'left', categoryId: entry.categoryId, queuedAt: entry.queuedAt });
    return true;
  }

  // ------------------------------------------------------------------ rooms
  const createRoom = (user, categoryIdRaw) => withUserLock(user, (uid) => createRoomLocked(user, uid, categoryIdRaw));

  async function createRoomLocked(user, uid, categoryIdRaw) {
    assertFree(user);
    const categoryId = await resolveCategory(categoryIdRaw);
    await ensurePlayable(categoryId);
    leaveQueue(uid, { silent: true });
    cancelRoom(uid, 'cancelled');

    let code = genCode();
    while (rooms.has(code)) code = genCode();
    const room = { code, hostId: uid, host: user, categoryId, createdAt: Date.now(), timer: null };
    room.timer = setTimeout(() => cancelRoom(uid, 'expired'), config.match.roomTtlMs);
    if (room.timer.unref) room.timer.unref();
    rooms.set(code, room);
    userRoom.set(uid, code);
    emitUser(uid, 'room:status', { code, status: 'waiting', categoryId });
    return { code, categoryId };
  }

  const joinRoom = (user, codeRaw) => withUserLock(user, (uid) => joinRoomLocked(user, uid, codeRaw));

  async function joinRoomLocked(user, uid, codeRaw) {
    assertFree(user);
    const code = typeof codeRaw === 'string' ? codeRaw.trim().toUpperCase() : '';
    if (!code || code.length > 8) throw socketError('VALIDATION_ERROR', 'Room code is required');
    const room = rooms.get(code);
    if (!room) throw socketError('ROOM_NOT_FOUND', 'No open room with that code');
    if (room.hostId === uid) throw socketError('ROOM_OWN', 'You cannot join your own room');
    if (engine.activeMatchFor(room.hostId) || engine.isBusy(room.hostId)) {
      cancelRoom(room.hostId, 'cancelled');
      throw socketError('ROOM_NOT_FOUND', 'The host is no longer available');
    }

    leaveQueue(uid, { silent: true });
    cancelRoom(uid, 'cancelled');
    clearTimeout(room.timer);
    rooms.delete(code);
    userRoom.delete(room.hostId);

    let live;
    try {
      live = await startMatch(
        { userId: room.hostId, user: room.host, categoryId: room.categoryId },
        { userId: uid, user, categoryId: room.categoryId },
        'room',
      );
    } catch (err) {
      emitUser(room.hostId, 'room:status', { code, status: 'cancelled', categoryId: room.categoryId, reason: err.code || 'INTERNAL_ERROR' });
      throw err;
    }
    const payload = { code, status: 'started', categoryId: live.categoryId, matchId: live.id };
    emitUser(room.hostId, 'room:status', payload);
    emitUser(uid, 'room:status', payload);
    return { matchId: live.id, code };
  }

  function cancelRoom(userId, status = 'cancelled') {
    const code = userRoom.get(userId);
    if (!code) return false;
    const room = rooms.get(code);
    userRoom.delete(userId);
    if (room) {
      clearTimeout(room.timer);
      rooms.delete(code);
      emitUser(userId, 'room:status', { code, status, categoryId: room.categoryId });
    }
    return true;
  }

  function infoFor(userId) {
    const q = queue.get(userId);
    const code = userRoom.get(userId);
    const room = code ? rooms.get(code) : null;
    return {
      queue: q ? { categoryId: q.categoryId, queuedAt: q.queuedAt } : null,
      room: room ? { code: room.code, categoryId: room.categoryId, createdAt: room.createdAt } : null,
    };
  }

  function dropUser(userId) {
    leaveQueue(userId, { silent: true });
    cancelRoom(userId, 'cancelled');
  }

  function shutdown() {
    for (const room of rooms.values()) clearTimeout(room.timer);
    rooms.clear();
    userRoom.clear();
    queue.clear();
  }

  return {
    joinQueue,
    leaveQueue,
    createRoom,
    joinRoom,
    cancelRoom,
    infoFor,
    dropUser,
    queueSize: () => queue.size,
    roomCount: () => rooms.size,
    shutdown,
  };
}

module.exports = { createMatchmaking };
