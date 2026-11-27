'use strict';

const { Match, Category, User } = require('../models');
const { questionService } = require('../services/questionService');
const { tierForXp } = require('../services/rankService');
const { pointsFor } = require('./scoring');
const { AppError } = require('../utils/errors');

const socketError = (code, message, extra) => {
  const err = new AppError(400, code, message);
  if (extra) Object.assign(err, extra);
  return err;
};

// Tolerance for setTimeout jitter: an answer that arrives a few ms after the nominal deadline but
// before the server-side timer has fired is still accepted.
const DEADLINE_GRACE_MS = 150;
// Finished matches stay in memory briefly so late `match:join` calls get the final state.
const RETENTION_MS = 60 * 1000;

/**
 * Authoritative in-memory match engine. One instance per process.
 * Persists every answer and the final result to MongoDB; broadcasts via Socket.IO rooms `user:<id>`.
 */
function createMatchEngine({ config, io, logger, resultService }) {
  const matches = new Map(); // matchId -> live match
  const userMatch = new Map(); // userId -> matchId (active only)
  const pending = new Set(); // userIds whose match is being created (reserved synchronously)
  const unsettled = new Map(); // matchId -> { live, endReason, forfeiterId } whose finalisation failed (DB down)
  const FINALIZE_RETRY_DELAYS_MS = [0, 1000, 3000, 7000];

  const now = () => Date.now();

  // ------------------------------------------------------------------ state projection
  function playerView(live, p) {
    const answered = live.phase === 'question' || live.phase === 'reveal'
      ? live.answers.has(answerKey(live.questionIndex, p.userId))
      : false;
    return {
      userId: p.userId,
      username: p.username,
      xp: p.xpBefore,
      tier: tierForXp(p.xpBefore),
      score: p.score,
      correctCount: p.correctCount,
      connected: p.connected,
      answeredCurrent: answered,
    };
  }

  function stateFor(live, userId) {
    const state = {
      matchId: live.id,
      status: live.status,
      phase: live.phase,
      mode: live.mode,
      category: { id: live.categoryId, name: live.categoryName },
      questionCount: live.questions.length,
      questionIndex: live.questionIndex,
      serverTime: now(),
      phaseStartedAt: live.phaseStartedAt,
      phaseEndsAt: live.phaseEndsAt,
      players: live.players.map((p) => playerView(live, p)),
      myAnswer: null,
      result: live.result,
      // true when the match has ended but the durable result is not available yet (DB outage); retried in the background
      resultPending: live.phase === 'finished' && !live.result,
    };
    if ((live.phase === 'question' || live.phase === 'reveal') && live.questionIndex >= 0) {
      const q = live.questions[live.questionIndex];
      state.question = {
        index: live.questionIndex,
        text: q.text,
        options: [...q.options],
        difficulty: q.difficulty,
        timeLimitMs: q.timeLimitMs,
        startedAt: live.questionStartedAt,
        endsAt: live.questionEndsAt,
      };
      const mine = userId ? live.answers.get(answerKey(live.questionIndex, userId)) : null;
      if (mine) state.myAnswer = { optionIndex: mine.optionIndex, correct: mine.correct, points: mine.points, timeMs: mine.timeMs };
      if (live.phase === 'reveal') {
        const answers = {};
        for (const p of live.players) {
          const a = live.answers.get(answerKey(live.questionIndex, p.userId));
          if (a) answers[p.userId] = { optionIndex: a.optionIndex, correct: a.correct, points: a.points, timeMs: a.timeMs };
        }
        state.reveal = { correctIndex: q.correctIndex, explanation: q.explanation || '', answers };
      }
    }
    return state;
  }

  const answerKey = (qIndex, userId) => `${qIndex}:${userId}`;

  function broadcastState(live) {
    for (const p of live.players) {
      io.to(`user:${p.userId}`).emit('match:state', stateFor(live, p.userId));
    }
  }

  function emitToPlayers(live, event, payload) {
    for (const p of live.players) io.to(`user:${p.userId}`).emit(event, payload);
  }

  // ------------------------------------------------------------------ lifecycle
  async function createMatch({ users, categoryId, mode = 'queue' }) {
    if (!Array.isArray(users) || users.length !== 2) throw new Error('createMatch requires exactly two users');
    const ids = users.map((u) => u._id.toString());
    for (const u of users) {
      const uid = u._id.toString();
      if (userMatch.has(uid)) throw socketError('ALREADY_IN_MATCH', `${u.username} is already in a match`); // no matchId: it may belong to the partner
      if (pending.has(uid)) throw socketError('ALREADY_IN_MATCH', `${u.username} is already being matched`);
    }
    // Reserve both players synchronously, before the first await, so no concurrent
    // createMatch can pick either of them up (SEC-09).
    for (const uid of ids) pending.add(uid);
    try {
      return await createMatchReserved({ users, ids, categoryId, mode });
    } finally {
      for (const uid of ids) pending.delete(uid);
    }
  }

  async function createMatchReserved({ users: handshakeUsers, ids, categoryId, mode }) {
    // Always read fresh user documents: socket-held copies go stale after the first match (xp, username).
    const freshDocs = await User.find({ _id: { $in: ids } });
    const users = ids.map((id) => freshDocs.find((u) => u._id.toString() === id) || handshakeUsers.find((u) => u._id.toString() === id));
    let category = categoryId ? await Category.findOne({ _id: categoryId, isActive: true }).lean() : null;
    if (!category) category = await questionService.randomPlayableCategory();
    if (!category) throw socketError('NO_QUESTIONS', 'No category with active questions is available');

    const sampled = await questionService.sample(category._id, config.match.questionCount);
    if (!sampled.length) throw socketError('NO_QUESTIONS', 'This category has no active questions yet');

    const questions = sampled.map((q) => ({
      questionId: q._id,
      text: q.text,
      options: [...q.options],
      correctIndex: q.correctIndex,
      difficulty: q.difficulty || 'medium',
      explanation: q.explanation || '',
      timeLimitMs: Math.min(q.timeLimitMs || config.match.questionMs, config.match.questionMsCap || Infinity),
    }));

    let doc;
    try {
      doc = await Match.create({
      status: 'active',
      mode,
      categoryId: category._id,
      categoryName: category.name,
      questions,
      players: users.map((u) => ({ userId: u._id, username: u.username, xpBefore: u.xp })),
      playerIds: users.map((u) => u._id),
      startedAt: new Date(),
      });
    } catch (err) {
      if (err && err.code === 11000) throw socketError('ALREADY_IN_MATCH', 'One of the players is already in an active match');
      throw err;
    }

    const live = {
      id: doc._id.toString(),
      mode,
      status: 'active',
      phase: 'countdown',
      categoryId: category._id.toString(),
      categoryName: category.name,
      questions,
      players: users.map((u) => ({
        userId: u._id.toString(),
        username: u.username,
        xpBefore: u.xp,
        score: 0,
        correctCount: 0,
        connected: io.sockets.adapter.rooms.has(`user:${u._id.toString()}`),
      })),
      answers: new Map(),
      questionIndex: -1,
      phaseStartedAt: null,
      phaseEndsAt: null,
      questionStartedAt: null,
      questionEndsAt: null,
      timer: null,
      result: null,
      finishing: null,
      forfeiterId: null,
      pendingWrites: new Set(), // in-flight answer persistence promises (drained before finalisation)
    };

    matches.set(live.id, live);
    for (const uid of ids) userMatch.set(uid, live.id);

    startCountdown(live);
    logger.info(`match ${live.id} created (${category.name}, ${questions.length} questions): ${live.players.map((p) => p.username).join(' vs ')}`);
    return live;
  }

  function schedule(live, delayMs, fn) {
    clearTimeout(live.timer);
    live.timer = setTimeout(() => {
      live.timer = null;
      try {
        const out = fn();
        if (out && typeof out.catch === 'function') out.catch((err) => logger.error(`match ${live.id} timer error`, err));
      } catch (err) {
        logger.error(`match ${live.id} timer error`, err);
      }
    }, Math.max(0, delayMs));
    if (live.timer.unref) live.timer.unref();
  }

  function startCountdown(live) {
    const t = now();
    live.phase = 'countdown';
    live.questionIndex = -1;
    live.phaseStartedAt = t;
    live.phaseEndsAt = t + config.match.countdownMs;
    broadcastState(live);
    schedule(live, config.match.countdownMs, () => startQuestion(live, 0));
  }

  function startQuestion(live, index) {
    if (live.status !== 'active') return;
    const q = live.questions[index];
    const t = now();
    live.phase = 'question';
    live.questionIndex = index;
    live.phaseStartedAt = t;
    live.phaseEndsAt = t + q.timeLimitMs;
    live.questionStartedAt = t;
    live.questionEndsAt = live.phaseEndsAt;
    broadcastState(live);
    schedule(live, q.timeLimitMs, () => closeQuestion(live, index));
  }

  function closeQuestion(live, index) {
    if (live.status !== 'active' || live.phase !== 'question' || live.questionIndex !== index) return;
    const t = now();
    live.phase = 'reveal';
    live.phaseStartedAt = t;
    live.phaseEndsAt = t + config.match.revealMs;
    broadcastState(live);
    schedule(live, config.match.revealMs, () => {
      if (index + 1 < live.questions.length) startQuestion(live, index + 1);
      else return finish(live, { endReason: 'completed' });
      return undefined;
    });
  }

  async function finish(live, { endReason, forfeiterId = null }) {
    if (live.finishing) return live.finishing;
    clearTimeout(live.timer);
    live.timer = null;
    live.status = 'finished';
    live.phase = 'finished';
    live.phaseStartedAt = now();
    live.phaseEndsAt = null;
    live.forfeiterId = forfeiterId;

    live.finishing = (async () => {
      // Drain answer writes that are still in flight so the durable copy matches memory.
      if (live.pendingWrites.size) await Promise.allSettled([...live.pendingWrites]);
      let lastError = null;
      for (const [attempt, delay] of FINALIZE_RETRY_DELAYS_MS.entries()) {
        if (delay) await new Promise((r) => setTimeout(r, delay));
        try {
          applyResult(live, await resultService.finalize({ matchId: live.id, endReason, forfeiterId, resumeIfFinalizing: attempt > 0 }));
          lastError = null;
          break;
        } catch (err) {
          lastError = err;
          logger.error(`match ${live.id} finalisation attempt failed (${err.message}); retrying`);
        }
      }
      for (const p of live.players) if (userMatch.get(p.userId) === live.id) userMatch.delete(p.userId);
      if (lastError || !live.result) {
        // Database unreachable: answers are durable, the result will be settled when it returns.
        unsettled.set(live.id, { live, endReason, forfeiterId });
        logger.error(`match ${live.id} left unsettled; background retry scheduled`);
        broadcastState(live); // resultPending: true
        return null;
      }
      logger.info(`match ${live.id} finished (${endReason}) winner=${live.result.winnerId || 'draw'}`);
      emitToPlayers(live, 'match:finished', { matchId: live.id, result: live.result });
      broadcastState(live);
      retain(live);
      return live.result;
    })();
    return live.finishing;
  }

  function applyResult(live, result) {
    live.result = result;
    if (!result) return;
    if (result.endReason === 'abandoned') live.status = 'abandoned';
    for (const p of live.players) {
      const r = result.players.find((x) => x.userId === p.userId);
      if (r) {
        p.score = r.score;
        p.correctCount = r.correctCount;
      }
    }
  }

  function retain(live) {
    const retention = setTimeout(() => matches.delete(live.id), RETENTION_MS);
    if (retention.unref) retention.unref();
  }

  /** Retry finalisations that failed because the database was unreachable. Called by the periodic sweep. */
  async function settleUnsettled() {
    let settled = 0;
    for (const [matchId, entry] of [...unsettled.entries()]) {
      try {
        const result = await resultService.finalize({ matchId, endReason: entry.endReason, forfeiterId: entry.forfeiterId, resumeIfFinalizing: true });
        if (!result) continue;
        unsettled.delete(matchId);
        applyResult(entry.live, result);
        emitToPlayers(entry.live, 'match:finished', { matchId, result });
        broadcastState(entry.live);
        retain(entry.live);
        settled += 1;
        logger.info(`match ${matchId} settled after retry`);
      } catch (err) {
        logger.warn(`match ${matchId} still unsettled: ${err.message}`);
      }
    }
    return settled;
  }

  // ------------------------------------------------------------------ player actions
  async function submitAnswer({ matchId, userId, questionIndex, optionIndex }) {
    const live = matches.get(matchId);
    if (!live) throw socketError('MATCH_NOT_FOUND', 'Match not found or no longer active');
    const player = live.players.find((p) => p.userId === userId);
    if (!player) throw socketError('NOT_PARTICIPANT', 'You are not a participant of this match');
    if (live.status !== 'active') throw socketError('MATCH_NOT_ACTIVE', 'The match has already ended');
    if (typeof questionIndex !== 'number' || typeof optionIndex !== 'number'
      || !Number.isInteger(questionIndex) || !Number.isInteger(optionIndex)) {
      throw socketError('VALIDATION_ERROR', 'questionIndex and optionIndex must be integers');
    }
    if (live.phase === 'countdown' || questionIndex !== live.questionIndex) {
      throw socketError('WRONG_QUESTION', `Question ${questionIndex} is not the current question`);
    }
    const key = answerKey(questionIndex, userId);
    const existing = live.answers.get(key);
    if (existing) {
      return { accepted: false, duplicate: true, correct: existing.correct, points: existing.points, timeMs: existing.timeMs, score: player.score };
    }
    const receivedAt = now();
    if (live.phase !== 'question' || receivedAt > live.questionEndsAt + DEADLINE_GRACE_MS) {
      throw socketError('QUESTION_CLOSED', 'Time is up for this question');
    }
    const q = live.questions[questionIndex];
    if (optionIndex < 0 || optionIndex >= q.options.length) {
      throw socketError('VALIDATION_ERROR', 'optionIndex out of range');
    }

    const timeMs = Math.min(q.timeLimitMs, Math.max(0, receivedAt - live.questionStartedAt));
    const correct = optionIndex === q.correctIndex;
    const points = pointsFor({ correct, timeMs, timeLimitMs: q.timeLimitMs });
    const record = { optionIndex, correct, points, timeMs, answeredAt: receivedAt };

    // Reserve synchronously so a concurrent duplicate from the same user is rejected.
    live.answers.set(key, record);
    player.score += points;
    if (correct) player.correctCount += 1;

    const rollback = () => {
      live.answers.delete(key);
      player.score -= points;
      if (correct) player.correctCount -= 1;
    };
    const write = Match.updateOne(
      { _id: live.id, status: 'active', answers: { $not: { $elemMatch: { userId: player.userId, questionIndex } } } },
      {
        $push: { answers: { userId, questionIndex, optionIndex, correct, points, timeMs, answeredAt: new Date(receivedAt) } },
        $inc: { 'players.$[p].score': points, 'players.$[p].correctCount': correct ? 1 : 0 },
      },
      { arrayFilters: [{ 'p.userId': userId }] },
    );
    live.pendingWrites.add(write);
    try {
      const res = await write;
      if (!res.matchedCount) {
        // The match was finalised/abandoned (or the answer already existed) while the write was in flight.
        rollback();
        throw socketError('MATCH_NOT_ACTIVE', 'The match ended before your answer was saved');
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      rollback();
      logger.error(`match ${live.id} failed to persist answer`, err);
      throw socketError('INTERNAL_ERROR', 'Could not save your answer, please retry');
    } finally {
      live.pendingWrites.delete(write);
    }

    const allAnswered = live.players.every((p) => live.answers.has(answerKey(questionIndex, p.userId)));
    emitToPlayers(live, 'match:score', {
      matchId: live.id,
      questionIndex,
      serverTime: now(),
      players: live.players.map((p) => ({
        userId: p.userId,
        score: p.score,
        correctCount: p.correctCount,
        answeredCurrent: live.answers.has(answerKey(questionIndex, p.userId)),
      })),
      allAnswered,
    });

    if (allAnswered) closeQuestion(live, questionIndex);

    return { accepted: true, correct, points, timeMs, score: player.score };
  }

  async function forfeit({ matchId, userId }) {
    const live = matches.get(matchId);
    if (!live) throw socketError('MATCH_NOT_FOUND', 'Match not found or no longer active');
    const player = live.players.find((p) => p.userId === userId);
    if (!player) throw socketError('NOT_PARTICIPANT', 'You are not a participant of this match');
    if (live.status !== 'active') return { left: true, alreadyFinished: true };
    await finish(live, { endReason: 'forfeit', forfeiterId: userId });
    return { left: true };
  }

  function setConnected(userId, connected) {
    const matchId = userMatch.get(userId);
    if (!matchId) return null;
    const live = matches.get(matchId);
    if (!live) return null;
    const player = live.players.find((p) => p.userId === userId);
    if (!player || player.connected === connected) return live;
    player.connected = connected;
    emitToPlayers(live, 'match:presence', { matchId: live.id, userId, connected, serverTime: now() });
    return live;
  }

  /** (Re)attach a socket to a match it participates in; returns the personalised state. */
  async function attach({ matchId, userId }) {
    const live = matches.get(matchId);
    if (live) {
      if (!live.players.some((p) => p.userId === userId)) throw socketError('NOT_PARTICIPANT', 'You are not a participant of this match');
      if (live.status === 'active') setConnected(userId, true);
      return stateFor(live, userId);
    }
    // Not in memory: serve a durable snapshot for finished matches (reconnect after retention).
    const doc = await Match.findById(matchId);
    if (!doc) throw socketError('MATCH_NOT_FOUND', 'Match not found');
    if (!doc.playerIds.some((id) => id.toString() === userId)) throw socketError('NOT_PARTICIPANT', 'You are not a participant of this match');
    return stateFromDoc(doc);
  }

  function stateFromDoc(doc) {
    // Only finished/abandoned matches are served from the database. A match that is still
    // `active`/`finalizing` in the DB but unknown to this process is in the middle of finalisation
    // or about to be swept; report it as finished-without-result rather than an endless countdown.
    const status = doc.status === 'finalizing' || doc.status === 'active' ? 'finished' : doc.status;
    return {
      matchId: doc._id.toString(),
      status,
      phase: 'finished',
      mode: doc.mode,
      category: { id: doc.categoryId.toString(), name: doc.categoryName },
      questionCount: doc.questions.length,
      questionIndex: doc.questions.length - 1,
      serverTime: now(),
      phaseStartedAt: doc.finishedAt ? doc.finishedAt.getTime() : null,
      phaseEndsAt: null,
      players: doc.players.map((p) => ({
        userId: p.userId.toString(),
        username: p.username,
        xp: p.xpBefore,
        tier: tierForXp(p.xpBefore),
        score: p.score,
        correctCount: p.correctCount,
        connected: false,
        answeredCurrent: false,
      })),
      myAnswer: null,
      result: resultService.buildResult(doc),
    };
  }

  const activeMatchFor = (userId) => userMatch.get(userId) || null;
  const isBusy = (userId) => pending.has(userId);
  const getLive = (matchId) => matches.get(matchId) || null;
  const activeCount = () => [...matches.values()].filter((m) => m.status === 'active').length;
  const unsettledCount = () => unsettled.size;

  /**
   * Graceful shutdown (RT-8): stop timers, mark every live match abandoned in the database and
   * tell connected players with a terminal `match:state` before sockets are closed.
   */
  async function shutdown() {
    const active = [...matches.values()].filter((m) => m.status === 'active');
    for (const live of matches.values()) clearTimeout(live.timer);
    if (active.length) {
      const now_ = now();
      try {
        await Match.updateMany(
          { _id: { $in: active.map((m) => m.id) }, status: 'active' },
          { $set: { status: 'abandoned', endReason: 'abandoned', finishedAt: new Date(now_) } },
        );
      } catch (err) {
        logger.error('shutdown: failed to mark live matches abandoned', err);
      }
      for (const live of active) {
        live.status = 'abandoned';
        live.phase = 'finished';
        live.phaseEndsAt = null;
        live.result = {
          winnerId: null,
          draw: false,
          endReason: 'abandoned',
          finishedAt: now_,
          players: live.players.map((p) => ({
            userId: p.userId, username: p.username, score: p.score, correctCount: p.correctCount,
            outcome: null, xpEarned: 0, xpBefore: p.xpBefore, xpAfter: p.xpBefore,
            tierBefore: tierForXp(p.xpBefore), tierAfter: tierForXp(p.xpBefore), xpBreakdown: [], newBadges: [],
          })),
        };
        emitToPlayers(live, 'match:finished', { matchId: live.id, result: live.result });
        broadcastState(live);
      }
    }
    matches.clear();
    userMatch.clear();
    pending.clear();
    unsettled.clear();
  }

  return {
    createMatch,
    submitAnswer,
    forfeit,
    attach,
    setConnected,
    activeMatchFor,
    isBusy,
    settleUnsettled,
    unsettledCount,
    getLive,
    stateFor,
    activeCount,
    shutdown,
  };
}

module.exports = { createMatchEngine, DEADLINE_GRACE_MS };
