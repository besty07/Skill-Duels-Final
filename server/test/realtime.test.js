'use strict';

/**
 * SkillDuels — two-player Socket.IO acceptance tests (worker 9/20).
 *
 * Boots a real `mongod` (mongodb-memory-server, or MONGO_URI_TEST) and the real HTTP + Socket.IO
 * server on an ephemeral port, then drives two independent socket.io-client connections ("two
 * browsers") through complete matches. Nothing is mocked.
 *
 *   cd server && NODE_ENV=test node --test test/realtime.test.js
 *   cd server && NODE_ENV=test node --test --test-reporter=spec test/realtime.test.js
 *
 * Spec coverage: FR-03 FR-04 FR-05 FR-02 FR-06 FR-07 NFR-01 NFR-03 NFR-04, AC-01..AC-06.
 * Contract: docs/CONTRACT.md §3 (Socket.IO protocol) and §2 (profile / leaderboard / matches).
 */

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'realtime-test-secret';
process.env.LOG_LEVEL = 'error';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { io: ioClient } = require('socket.io-client');

// ---------------------------------------------------------------------------------------------
// Pacing. MATCH_* env vars are read by loadConfig() when createServer() is called. Per-question
// time comes from Question.timeLimitMs, whose contract minimum is 5000 ms, so the timeout test
// (AC-03) really waits ~5 s. Everything else closes questions early (both players answer).
// ---------------------------------------------------------------------------------------------
const COUNTDOWN_MS = 300;
const REVEAL_MS = 400;
const QUESTION_COUNT = 3;
const QUESTION_MS = 5000;
const TIMER_SLACK_MS = 1000; // allowed setTimeout jitter for the authoritative timer
const LIVE_UPDATE_BUDGET_MS = 2500; // NFR-01 "without a noticeable delay" — hard ceiling; typical is <20 ms, the measured value is reported as a diagnostic
const T = 20000; // default per-test timeout

const ADMIN = { email: 'rt-admin@test.local', password: 'AdminPass123!', username: 'rt_admin' };
const OBJECT_ID_RE = /^[a-f\d]{24}$/i;

// ---------------------------------------------------------------------------------------------
// Shared harness state
// ---------------------------------------------------------------------------------------------
let mongo = null; // { uri, stop }
let server = null; // createServer() result
let baseUrl = '';
let admin = null; // { token, user }
const allClients = new Set();
let userSeq = 0;

function pickCachedMongoVersion() {
  // Prefer a mongod binary that is already on disk so the suite runs offline.
  if (process.env.MONGOMS_VERSION || process.env.MONGO_URI_TEST) return;
  const dirs = [
    process.env.MONGOMS_DOWNLOAD_DIR,
    path.join(os.homedir(), '.cache', 'mongodb-binaries'),
    path.join(__dirname, '..', 'node_modules', '.cache', 'mongodb-memory-server'),
    path.join(__dirname, '..', '..', 'node_modules', '.cache', 'mongodb-memory-server'),
  ].filter(Boolean);
  for (const dir of dirs) {
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    const hit = names.map((n) => /^mongod-\w+-\w+-(\d+\.\d+\.\d+)$/.exec(n)).find(Boolean);
    if (hit) {
      process.env.MONGOMS_VERSION = hit[1];
      return;
    }
  }
}

async function bootMongo() {
  if (process.env.MONGO_URI_TEST) {
    return { uri: process.env.MONGO_URI_TEST, stop: async () => {}, kind: 'external' };
  }
  pickCachedMongoVersion();
  // eslint-disable-next-line global-require
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const mongod = await MongoMemoryServer.create();
  return { uri: mongod.getUri(), stop: () => mongod.stop(), kind: 'memory' };
}

async function bootServer(mongoUri) {
  // eslint-disable-next-line global-require
  const { createServer } = require(path.join(__dirname, '..', 'src', 'server'));
  const srv = await createServer({
    configOverrides: {
      NODE_ENV: 'test',
      MONGO_URI: mongoUri,
      JWT_SECRET: process.env.JWT_SECRET,
      MATCH_COUNTDOWN_MS: String(COUNTDOWN_MS),
      MATCH_REVEAL_MS: String(REVEAL_MS),
      MATCH_QUESTION_COUNT: String(QUESTION_COUNT),
      ADMIN_EMAIL: ADMIN.email,
      ADMIN_PASSWORD: ADMIN.password,
      ADMIN_USERNAME: ADMIN.username,
      LOG_LEVEL: 'error',
    },
  });
  const port = await srv.listen(0);
  return { srv, url: `http://127.0.0.1:${port}` };
}

// ---------------------------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------------------------
async function api(method, route, { token, body } = {}) {
  const headers = { accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${baseUrl}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, body: json };
}

async function registerUser(prefix) {
  userSeq += 1;
  const tag = `${prefix}${userSeq}_${Math.random().toString(36).slice(2, 6)}`;
  const body = { username: tag.slice(0, 20), email: `${tag}@test.local`, password: 'Password123!' };
  const res = await api('POST', '/api/auth/register', { body });
  assert.equal(res.status, 201, `register ${tag} -> ${res.status} ${JSON.stringify(res.body)}`);
  return { ...body, id: res.body.user.id, token: res.body.token, user: res.body.user };
}

async function loginAdmin() {
  const res = await api('POST', '/api/auth/login', { body: { email: ADMIN.email, password: ADMIN.password } });
  if (res.status === 200 && res.body.user.role === 'admin') return { token: res.body.token, user: res.body.user };
  // Fallback: promote a fresh user directly (only if the env bootstrap path did not work).
  const u = await registerUser('adminfb');
  await mongoose.connection.db.collection('users').updateOne({ _id: new mongoose.Types.ObjectId(u.id) }, { $set: { role: 'admin' } });
  const again = await api('POST', '/api/auth/login', { body: { email: u.email, password: u.password } });
  assert.equal(again.status, 200);
  return { token: again.body.token, user: again.body.user, viaFallback: true, bootstrapStatus: res.status };
}

/** Admin API fixtures: a category with `count` questions, each with a known correct option. */
async function createCategory({ name, count, timeLimitMs = QUESTION_MS }) {
  const cat = await api('POST', '/api/admin/categories', { token: admin.token, body: { name, description: 'realtime fixtures', icon: '🧪' } });
  assert.equal(cat.status, 201, `create category -> ${cat.status} ${JSON.stringify(cat.body)}`);
  const categoryId = cat.body.category.id;
  const fixture = { id: categoryId, name, questions: [], answerKey: new Map() };
  if (count > 0) {
    const questions = Array.from({ length: count }, (_, i) => ({
      categoryId,
      text: `${name} Q${i + 1}: which option is marked correct?`,
      options: ['Option A', 'Option B', 'Option C', 'Option D'],
      correctIndex: i % 4,
      difficulty: 'easy',
      explanation: `Option ${'ABCD'[i % 4]} is the right one`,
      timeLimitMs,
    }));
    const bulk = await api('POST', '/api/admin/questions/bulk', { token: admin.token, body: { questions } });
    assert.equal(bulk.status, 201, `bulk questions -> ${bulk.status} ${JSON.stringify(bulk.body)}`);
    fixture.questions = bulk.body.questions;
    for (const q of bulk.body.questions) fixture.answerKey.set(q.text, q.correctIndex);
  }
  return fixture;
}

async function addQuestion(fixture, text) {
  const res = await api('POST', '/api/admin/questions', {
    token: admin.token,
    body: { categoryId: fixture.id, text, options: ['Yes', 'No', 'Maybe'], correctIndex: 2, difficulty: 'medium', timeLimitMs: QUESTION_MS },
  });
  assert.equal(res.status, 201, `add question -> ${res.status} ${JSON.stringify(res.body)}`);
  fixture.questions.push(res.body.question);
  fixture.answerKey.set(res.body.question.text, res.body.question.correctIndex);
  return res.body.question;
}

const correctFor = (fixture, question) => {
  const idx = fixture.answerKey.get(question.text);
  assert.notEqual(idx, undefined, `question "${question.text}" is not one of the fixtures`);
  return idx;
};
const wrongFor = (fixture, question) => (correctFor(fixture, question) + 1) % question.options.length;

// ---------------------------------------------------------------------------------------------
// Socket client with an event recorder ("a browser tab")
// ---------------------------------------------------------------------------------------------
const summarize = (entries) =>
  entries
    .map((e) => {
      const p = e.payload || {};
      const bits = [e.event];
      if (p.phase) bits.push(`phase=${p.phase}`);
      if (p.questionIndex !== undefined) bits.push(`q=${p.questionIndex}`);
      if (p.status) bits.push(`status=${p.status}`);
      if (p.connected !== undefined) bits.push(`connected=${p.connected}`);
      return bits.join(' ');
    })
    .join(' | ') || '(nothing)';

function createClient(token, label) {
  const socket = ioClient(baseUrl, {
    auth: token === undefined ? {} : { token },
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    autoConnect: false,
    timeout: 5000,
  });
  const events = [];
  socket.onAny((event, payload) => events.push({ event, payload, at: Date.now() }));

  const client = {
    label,
    socket,
    events,
    mark: () => events.length,
    find(event, pred = () => true, since = 0) {
      for (let i = since; i < events.length; i += 1) {
        const e = events[i];
        if (e.event === event && pred(e.payload, e)) return e;
      }
      return null;
    },
    all(event, pred = () => true, since = 0) {
      return events.slice(since).filter((e) => e.event === event && pred(e.payload, e));
    },
    waitFor(event, pred = () => true, { since = 0, timeout = 5000 } = {}) {
      return new Promise((resolve, reject) => {
        const first = client.find(event, pred, since);
        if (first) {
          resolve(first);
          return;
        }
        let done = false;
        const onAny = () => {
          if (done) return;
          const hit = client.find(event, pred, since);
          if (hit) {
            done = true;
            clearTimeout(timer);
            socket.offAny(onAny);
            resolve(hit);
          }
        };
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          socket.offAny(onAny);
          reject(new Error(`[${label}] timed out after ${timeout} ms waiting for '${event}'. Seen since mark: ${summarize(events.slice(since))}`));
        }, timeout);
        socket.onAny(onAny);
      });
    },
    emit(event, payload = {}, timeout = 5000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`[${label}] no ack for '${event}' within ${timeout} ms`)), timeout);
        socket.emit(event, payload, (ack) => {
          clearTimeout(timer);
          resolve(ack);
        });
      });
    },
    async connect() {
      await new Promise((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
        socket.connect();
      });
      const ready = await client.waitFor('session:ready');
      return ready.payload;
    },
    disconnect() {
      socket.disconnect();
    },
  };
  allClients.add(client);
  return client;
}

/** Connects with a (possibly invalid) token and resolves with the connect_error, or rejects if it connects. */
async function expectConnectError(token) {
  const socket = ioClient(baseUrl, { auth: token === undefined ? {} : { token }, transports: ['websocket'], forceNew: true, reconnection: false, timeout: 5000 });
  try {
    return await new Promise((resolve, reject) => {
      socket.once('connect', () => reject(new Error('socket connected but should have been rejected')));
      socket.once('connect_error', resolve);
    });
  } finally {
    socket.close();
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Everything in a MatchState that must be identical for both players. */
const sharedView = (state) => {
  const { serverTime, myAnswer, ...rest } = state; // eslint-disable-line no-unused-vars
  return rest;
};

const playerOf = (state, userId) => state.players.find((p) => p.userId === userId);

// ---------------------------------------------------------------------------------------------
// Match-flow helpers
// ---------------------------------------------------------------------------------------------
async function startQueueMatch(A, B, categoryId) {
  const mA = A.mark();
  const mB = B.mark();
  const ackA = await A.emit('queue:join', { categoryId });
  assert.equal(ackA.ok, true, `A queue:join ack ${JSON.stringify(ackA)}`);
  assert.equal(ackA.status, 'queued');
  const queuedA = await A.waitFor('queue:status', (p) => p.status === 'queued', { since: mA });
  assert.equal(queuedA.payload.categoryId, categoryId);
  assert.equal(typeof queuedA.payload.queuedAt, 'number');

  const ackB = await B.emit('queue:join', { categoryId });
  assert.equal(ackB.ok, true, `B queue:join ack ${JSON.stringify(ackB)}`);
  assert.equal(ackB.status, 'matched');
  assert.match(String(ackB.matchId), OBJECT_ID_RE);
  const matchId = ackB.matchId;

  const matchedA = await A.waitFor('queue:status', (p) => p.status === 'matched', { since: mA });
  assert.equal(matchedA.payload.matchId, matchId, 'A is told about the same match');
  const matchedB = await B.waitFor('queue:status', (p) => p.status === 'matched', { since: mB });
  assert.equal(matchedB.payload.matchId, matchId);

  const [cA, cB] = await Promise.all([
    A.waitFor('match:state', (p) => p.matchId === matchId && p.phase === 'countdown', { since: mA }),
    B.waitFor('match:state', (p) => p.matchId === matchId && p.phase === 'countdown', { since: mB }),
  ]);
  return { matchId, countdown: { A: cA.payload, B: cB.payload }, marks: { A: mA, B: mB } };
}

const isQuestion = (matchId, index) => (p) => p.matchId === matchId && p.phase === 'question' && p.questionIndex === index;
const isReveal = (matchId, index) => (p) => p.matchId === matchId && p.phase === 'reveal' && p.questionIndex === index;
const isFinished = (matchId) => (p) => p.matchId === matchId;

const waitQuestion = (client, matchId, index, since, timeout = COUNTDOWN_MS + REVEAL_MS + QUESTION_MS + TIMER_SLACK_MS) =>
  client.waitFor('match:state', isQuestion(matchId, index), { since, timeout });
const waitReveal = (client, matchId, index, since, timeout = QUESTION_MS + TIMER_SLACK_MS) =>
  client.waitFor('match:state', isReveal(matchId, index), { since, timeout });

/** Both players answer every remaining question (A per chooseA, B per chooseB) until the match finishes. */
async function playToCompletion({ A, B, matchId, fixture, fromIndex = 0, chooseA = correctFor, chooseB = wrongFor }) {
  const acks = { A: [], B: [] };
  const questionCount = (await A.waitFor('match:state', (p) => p.matchId === matchId)).payload.questionCount;
  for (let i = fromIndex; i < questionCount; i += 1) {
    const sA = A.mark();
    const sB = B.mark();
    const [qA, qB] = await Promise.all([waitQuestion(A, matchId, i, 0), waitQuestion(B, matchId, i, 0)]);
    const ackA = await A.emit('match:answer', { matchId, questionIndex: i, optionIndex: chooseA(fixture, qA.payload.question) });
    const ackB = await B.emit('match:answer', { matchId, questionIndex: i, optionIndex: chooseB(fixture, qB.payload.question) });
    assert.equal(ackA.ok, true, `A answer q${i}: ${JSON.stringify(ackA)}`);
    assert.equal(ackB.ok, true, `B answer q${i}: ${JSON.stringify(ackB)}`);
    acks.A.push(ackA);
    acks.B.push(ackB);
    await Promise.all([waitReveal(A, matchId, i, sA), waitReveal(B, matchId, i, sB)]);
  }
  const [fA, fB] = await Promise.all([
    A.waitFor('match:finished', isFinished(matchId), { timeout: REVEAL_MS + 5000 }),
    B.waitFor('match:finished', isFinished(matchId), { timeout: REVEAL_MS + 5000 }),
  ]);
  return { acks, finished: { A: fA.payload, B: fB.payload }, questionCount };
}

// =============================================================================================
describe('SkillDuels realtime — two-player acceptance (Socket.IO)', { timeout: 120000 }, () => {
  before(async () => {
    mongo = await bootMongo();
    const booted = await bootServer(mongo.uri);
    server = booted.srv;
    baseUrl = booted.url;
    admin = await loginAdmin();
    const health = await api('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.body.db, 'connected', 'server reports a connected database');
  }, { timeout: 90000 });

  after(async () => {
    for (const c of allClients) {
      try {
        c.disconnect();
      } catch {
        /* ignore */
      }
    }
    allClients.clear();
    if (server) {
      try {
        server.httpServer.closeAllConnections?.();
      } catch {
        /* ignore */
      }
      await server.close({ disconnect: true });
    }
    if (mongo) await mongo.stop();
  }, { timeout: 30000 });

  // -------------------------------------------------------------------------------------------
  describe('T1 socket authentication (NFR-03, CONTRACT §3.1)', () => {
    it('admin bootstrapped through ADMIN_EMAIL/ADMIN_PASSWORD (or fallback) and can call admin routes', { timeout: T }, async () => {
      assert.equal(admin.user.role, 'admin');
      const res = await api('GET', '/api/admin/stats', { token: admin.token });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(typeof res.body.queueSize, 'number');
    });

    it('rejects a socket without a token', { timeout: T }, async () => {
      const err = await expectConnectError(undefined);
      assert.equal(err.message, 'UNAUTHORIZED');
    });

    it('rejects a garbage token and a token signed with another secret', { timeout: T }, async () => {
      const e1 = await expectConnectError('not-a-jwt');
      assert.equal(e1.message, 'UNAUTHORIZED');
      const forged = jwt.sign({ sub: new mongoose.Types.ObjectId().toString(), role: 'admin' }, 'wrong-secret', { expiresIn: '1h' });
      const e2 = await expectConnectError(forged);
      assert.equal(e2.message, 'UNAUTHORIZED');
    });

    it('rejects a well-signed token whose user does not exist', { timeout: T }, async () => {
      const ghost = jwt.sign({ sub: new mongoose.Types.ObjectId().toString(), role: 'player' }, process.env.JWT_SECRET, { expiresIn: '1h' });
      const err = await expectConnectError(ghost);
      assert.equal(err.message, 'UNAUTHORIZED');
    });

    it('accepts a valid token and emits session:ready derived from the JWT subject', { timeout: T }, async () => {
      const u = await registerUser('auth');
      const c = createClient(u.token, 'auth');
      const ready = await c.connect();
      assert.equal(ready.userId, u.id);
      assert.equal(ready.userId, jwt.decode(u.token).sub, 'userId comes from the verified token, not the client');
      assert.equal(typeof ready.serverTime, 'number');
      assert.ok(Math.abs(ready.serverTime - Date.now()) < 5000);
      assert.equal(ready.activeMatchId, null);
      assert.equal(ready.queue, null);
      assert.equal(ready.room, null);
      const pong = await c.emit('ping:time');
      assert.equal(pong.ok, true);
      assert.equal(typeof pong.serverTime, 'number');
      c.disconnect();
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('T2–T6, T9, T10: full queue match between two authenticated users', () => {
    let fixture;
    let userA;
    let userB;
    let A;
    let B;
    let matchId;
    let countdown;
    let q0 = {}; // question-0 snapshots
    let scoreAfterA; // A's cumulative score after q0
    let ackA0;
    let finished;
    let acks;
    let questionCount;

    before(async () => {
      fixture = await createCategory({ name: `RT Main ${Date.now()}`, count: QUESTION_COUNT });
      userA = await registerUser('alice');
      userB = await registerUser('bob');
      A = createClient(userA.token, 'A');
      B = createClient(userB.token, 'B');
      await A.connect();
      await B.connect();
    }, { timeout: 30000 });

    it('T2 pairs two queued users into one match and both receive the countdown snapshot (FR-03)', { timeout: T }, async () => {
      const started = await startQueueMatch(A, B, fixture.id);
      matchId = started.matchId;
      countdown = started.countdown;
      for (const s of [countdown.A, countdown.B]) {
        assert.equal(s.status, 'active');
        assert.equal(s.phase, 'countdown');
        assert.equal(s.questionIndex, -1);
        assert.equal(s.category.id, fixture.id);
        assert.equal(s.questionCount, QUESTION_COUNT);
        assert.equal(s.players.length, 2);
        assert.deepEqual(new Set(s.players.map((p) => p.userId)), new Set([userA.id, userB.id]));
        assert.equal(s.phaseEndsAt - s.phaseStartedAt, COUNTDOWN_MS);
        assert.equal(s.question, undefined, 'no question is revealed during countdown');
        for (const p of s.players) {
          assert.equal(p.score, 0);
          assert.equal(p.correctCount, 0);
          assert.equal(p.connected, true);
          assert.equal(p.answeredCurrent, false);
          assert.equal(typeof p.username, 'string');
          assert.equal(p.tier, 'Bronze');
        }
      }
      assert.deepEqual(sharedView(countdown.A), sharedView(countdown.B), 'countdown snapshot identical for both players');
    });

    it('T2b a user who is already in a match cannot queue again (ALREADY_IN_MATCH carries matchId)', { timeout: T }, async () => {
      const ack = await A.emit('queue:join', { categoryId: fixture.id });
      assert.equal(ack.ok, false);
      assert.equal(ack.error.code, 'ALREADY_IN_MATCH');
      assert.equal(ack.error.matchId, matchId);
      const room = await A.emit('room:create', { categoryId: fixture.id });
      assert.equal(room.ok, false);
      assert.equal(room.error.code, 'ALREADY_IN_MATCH');
    });

    it('T3 both players receive the same first question, with no answer leaked (AC-01, NFR-03)', { timeout: T }, async () => {
      const [eA, eB] = await Promise.all([waitQuestion(A, matchId, 0, 0), waitQuestion(B, matchId, 0, 0)]);
      q0 = { A: eA.payload, B: eB.payload, atA: eA.at, atB: eB.at };
      assert.deepEqual(sharedView(q0.A), sharedView(q0.B), 'question snapshot identical for both players');
      assert.equal(q0.A.question.index, 0);
      assert.ok(fixture.answerKey.has(q0.A.question.text), 'question text comes from the fixture set');
      assert.deepEqual(q0.A.question.options, ['Option A', 'Option B', 'Option C', 'Option D']);
      assert.equal(q0.A.question.timeLimitMs, QUESTION_MS);
      assert.equal(q0.A.phaseEndsAt - q0.A.phaseStartedAt, QUESTION_MS, 'phase length equals the question time limit');
      assert.equal(q0.A.question.endsAt, q0.A.phaseEndsAt);
      assert.equal(q0.A.question.startedAt, q0.A.phaseStartedAt);
      assert.equal(q0.A.myAnswer, null);
      assert.equal(q0.A.reveal, undefined);
      const raw = JSON.stringify(q0.A) + JSON.stringify(q0.B);
      assert.doesNotMatch(raw, /correctIndex/, 'correctIndex never leaves the server during the question phase');
      assert.doesNotMatch(raw, /explanation/, 'explanation never leaves the server during the question phase');
      // AC-03 pre-condition: the question arrived promptly after the countdown ended.
      assert.ok(q0.A.phaseStartedAt >= countdown.A.phaseEndsAt - 50, 'question started no earlier than countdown end');
      assert.ok(q0.A.phaseStartedAt <= countdown.A.phaseEndsAt + TIMER_SLACK_MS, 'question started within slack after countdown end');
    });

    it('T6a validation: out-of-range option and stale question index are rejected without scoring', { timeout: T }, async () => {
      const bad = await B.emit('match:answer', { matchId, questionIndex: 0, optionIndex: 99 });
      assert.equal(bad.ok, false);
      assert.equal(bad.error.code, 'VALIDATION_ERROR');
      const stale = await B.emit('match:answer', { matchId, questionIndex: 1, optionIndex: 0 });
      assert.equal(stale.ok, false);
      assert.equal(stale.error.code, 'WRONG_QUESTION');
      const notInt = await B.emit('match:answer', { matchId, questionIndex: 0, optionIndex: 'zero' });
      assert.equal(notInt.ok, false);
      assert.equal(notInt.error.code, 'VALIDATION_ERROR');
      const unknown = await B.emit('match:answer', { matchId: new mongoose.Types.ObjectId().toString(), questionIndex: 0, optionIndex: 0 });
      assert.equal(unknown.ok, false);
      assert.equal(unknown.error.code, 'MATCH_NOT_FOUND');
      assert.equal(playerOf(await (async () => (await B.emit('match:join', { matchId })).state)(), userB.id).score, 0, 'rejected answers did not change the score');
    });

    it('T5 opponent sees the updated score live, without refresh (AC-02, FR-05, NFR-01)', { timeout: T }, async (t) => {
      const mB = B.mark();
      const optionIndex = correctFor(fixture, q0.A.question);
      const sentAt = Date.now();
      ackA0 = await A.emit('match:answer', { matchId, questionIndex: 0, optionIndex });
      assert.equal(ackA0.ok, true, JSON.stringify(ackA0));
      assert.equal(ackA0.accepted, true);
      assert.equal(ackA0.correct, true);
      assert.ok(ackA0.points >= 100 && ackA0.points <= 150, `correct answer scores 100–150, got ${ackA0.points}`);
      assert.ok(ackA0.timeMs >= 0 && ackA0.timeMs <= QUESTION_MS);
      assert.equal(ackA0.score, ackA0.points);
      scoreAfterA = ackA0.score;

      const live = await B.waitFor('match:score', (p) => p.matchId === matchId && p.questionIndex === 0, { since: mB, timeout: LIVE_UPDATE_BUDGET_MS });
      t.diagnostic(`AC-02 opponent score latency: ${live.at - sentAt} ms (answer sent -> opponent match:score received, includes the Mongo write)`);
      assert.ok(live.at - sentAt <= LIVE_UPDATE_BUDGET_MS, `opponent update took ${live.at - sentAt} ms`);
      const aView = live.payload.players.find((p) => p.userId === userA.id);
      const bView = live.payload.players.find((p) => p.userId === userB.id);
      assert.equal(aView.score, scoreAfterA, 'opponent sees exactly the score A was acked with');
      assert.equal(aView.correctCount, 1);
      assert.equal(aView.answeredCurrent, true);
      assert.equal(bView.score, 0);
      assert.equal(bView.answeredCurrent, false);
      assert.equal(live.payload.allAnswered, false);
      assert.equal(typeof live.payload.serverTime, 'number');
      assert.doesNotMatch(JSON.stringify(live.payload), /correctIndex|optionIndex/, 'score broadcast leaks neither the answer nor the chosen option');

      // A's own match:state via match:join is personalised with myAnswer, but shows no reveal yet.
      const mine = await A.emit('match:join', { matchId });
      assert.equal(mine.ok, true);
      assert.deepEqual(mine.state.myAnswer, { optionIndex, correct: true, points: ackA0.points, timeMs: ackA0.timeMs });
      assert.equal(mine.state.phase, 'question');
      assert.equal(mine.state.reveal, undefined);
    });

    it('T6 a duplicate answer is rejected idempotently and does not re-score or re-broadcast', { timeout: T }, async () => {
      const mB = B.mark();
      const wrongOption = wrongFor(fixture, q0.A.question);
      const dup = await A.emit('match:answer', { matchId, questionIndex: 0, optionIndex: wrongOption });
      assert.equal(dup.ok, true, 'duplicate is a no-op ack, not an error');
      assert.equal(dup.accepted, false);
      assert.equal(dup.duplicate, true);
      assert.equal(dup.correct, true, 'the original (first) answer stands');
      assert.equal(dup.points, ackA0.points);
      assert.equal(dup.score, scoreAfterA, 'score unchanged by the duplicate');
      await sleep(250);
      assert.equal(B.all('match:score', (p) => p.matchId === matchId, mB).length, 0, 'no extra match:score for a duplicate');
      const persisted = await mongoose.connection.db.collection('matches').findOne({ _id: new mongoose.Types.ObjectId(matchId) });
      const aAnswers = persisted.answers.filter((a) => a.userId.toString() === userA.id && a.questionIndex === 0);
      assert.equal(aAnswers.length, 1, 'exactly one persisted answer per (match,user,question)');
      assert.equal(persisted.players.find((p) => p.userId.toString() === userA.id).score, scoreAfterA, 'persisted score matches the ack (NFR-04)');
    });

    it('T5b when the second player answers, both get allAnswered and the question closes early into reveal', { timeout: T }, async () => {
      const mA = A.mark();
      const mB = B.mark();
      const optionIndex = wrongFor(fixture, q0.B.question);
      const ackB0 = await B.emit('match:answer', { matchId, questionIndex: 0, optionIndex });
      assert.equal(ackB0.ok, true, JSON.stringify(ackB0));
      assert.equal(ackB0.accepted, true);
      assert.equal(ackB0.correct, false);
      assert.equal(ackB0.points, 0);
      assert.equal(ackB0.score, 0);

      const [sA, sB] = await Promise.all([
        A.waitFor('match:score', (p) => p.matchId === matchId && p.questionIndex === 0 && p.allAnswered, { since: mA, timeout: LIVE_UPDATE_BUDGET_MS }),
        B.waitFor('match:score', (p) => p.matchId === matchId && p.questionIndex === 0 && p.allAnswered, { since: mB, timeout: LIVE_UPDATE_BUDGET_MS }),
      ]);
      assert.deepEqual(sA.payload.players, sB.payload.players, 'both players see the same scoreboard');
      assert.ok(sA.payload.players.every((p) => p.answeredCurrent));

      const [rA, rB] = await Promise.all([waitReveal(A, matchId, 0, mA, LIVE_UPDATE_BUDGET_MS), waitReveal(B, matchId, 0, mB, LIVE_UPDATE_BUDGET_MS)]);
      assert.ok(rA.payload.phaseStartedAt < q0.A.question.endsAt, 'question closed early once both answered');
      assert.equal(rA.payload.phaseEndsAt - rA.payload.phaseStartedAt, REVEAL_MS);
      assert.deepEqual(sharedView(rA.payload), sharedView(rB.payload), 'reveal snapshot identical apart from myAnswer');
      assert.equal(rA.payload.reveal.correctIndex, correctFor(fixture, q0.A.question), 'correctIndex revealed only now');
      assert.equal(typeof rA.payload.reveal.explanation, 'string');
      assert.equal(rA.payload.reveal.answers[userA.id].correct, true);
      assert.equal(rA.payload.reveal.answers[userB.id].correct, false);
      assert.equal(rA.payload.reveal.answers[userB.id].optionIndex, optionIndex);
      assert.equal(rA.payload.myAnswer.correct, true);
      assert.equal(rB.payload.myAnswer.correct, false);
      assert.equal(playerOf(rA.payload, userA.id).score, scoreAfterA);
      assert.equal(playerOf(rA.payload, userB.id).score, 0);
    });

    it('T6b re-sending an answer for a closed question stays idempotent (duplicate), never re-scores', { timeout: T }, async () => {
      // B already answered question 0, which is now in reveal: the engine must keep answering the
      // original record (idempotent) rather than erroring. The QUESTION_CLOSED path for a player who
      // has *not* answered is asserted in T7.
      const late = await B.emit('match:answer', { matchId, questionIndex: 0, optionIndex: 0 });
      assert.equal(late.ok, true);
      assert.equal(late.accepted, false);
      assert.equal(late.duplicate, true);
      assert.equal(late.score, 0, 'B still has 0 points');
    });

    it('T3b every subsequent question is identical for both players; the set is drawn from the category without repeats', { timeout: T + QUESTION_COUNT * (QUESTION_MS + REVEAL_MS) }, async () => {
      const out = await playToCompletion({ A, B, matchId, fixture, fromIndex: 1 });
      finished = out.finished;
      acks = out.acks;
      questionCount = out.questionCount;
      assert.equal(questionCount, QUESTION_COUNT);
      const seen = [];
      for (let i = 0; i < questionCount; i += 1) {
        const sA = A.find('match:state', isQuestion(matchId, i));
        const sB = B.find('match:state', isQuestion(matchId, i));
        assert.ok(sA && sB, `both players received question ${i}`);
        assert.deepEqual(sharedView(sA.payload), sharedView(sB.payload), `question ${i} identical for both players`);
        assert.ok(fixture.answerKey.has(sA.payload.question.text));
        seen.push(sA.payload.question.text);
        assert.doesNotMatch(JSON.stringify(sA.payload), /correctIndex/);
      }
      assert.equal(new Set(seen).size, seen.length, 'no question repeated inside one match');
      for (const a of acks.A) assert.equal(a.correct, true);
      for (const b of acks.B) assert.equal(b.correct, false);
    });

    it('T9 completion: match:finished exactly once per player with a consistent MatchResult (AC-04)', { timeout: T }, async () => {
      await sleep(300);
      assert.equal(A.all('match:finished', isFinished(matchId)).length, 1, 'A received match:finished exactly once');
      assert.equal(B.all('match:finished', isFinished(matchId)).length, 1, 'B received match:finished exactly once');
      assert.deepEqual(finished.A, finished.B, 'identical result for both players');
      const { result } = finished.A;
      assert.equal(result.endReason, 'completed');
      assert.equal(result.draw, false);
      assert.equal(result.winnerId, userA.id);
      assert.equal(typeof result.finishedAt, 'number');
      const rA = result.players.find((p) => p.userId === userA.id);
      const rB = result.players.find((p) => p.userId === userB.id);
      assert.equal(rA.outcome, 'win');
      assert.equal(rB.outcome, 'loss');
      assert.equal(rA.correctCount, questionCount);
      assert.equal(rB.correctCount, 0);
      assert.equal(rA.score, acks.A.reduce((s, a) => s + a.points, scoreAfterA));
      assert.equal(rB.score, 0);
      for (const r of [rA, rB]) {
        assert.equal(r.xpEarned, r.xpAfter - r.xpBefore, 'xpEarned equals the XP delta');
        assert.equal(r.xpBreakdown.reduce((s, b) => s + b.xp, 0), r.xpEarned, 'breakdown sums to xpEarned');
        assert.equal(r.xpBefore, 0, 'fresh users start from 0 XP');
        assert.equal(r.tierBefore, 'Bronze');
        assert.equal(r.tierAfter, 'Bronze');
        assert.ok(r.xpEarned > 0, 'XP never decreases and participation is rewarded');
      }
      // CONTRACT §3.5 XP table for a first-ever match of fresh users:
      // winner: win 50 + 3 correct ×10 + perfect 25 + first duel today 20 = 125; loser: 15 + 20 = 35.
      assert.equal(rA.xpEarned, 125, `winner XP per contract table, breakdown ${JSON.stringify(rA.xpBreakdown)}`);
      assert.equal(rB.xpEarned, 35, `loser XP per contract table, breakdown ${JSON.stringify(rB.xpBreakdown)}`);
      assert.deepEqual(rA.xpBreakdown.map((b) => b.key), ['win', 'correct', 'perfect', 'daily_first']);
      const badgeKeysA = rA.newBadges.map((b) => b.key);
      assert.ok(['first_match', 'first_win', 'perfect_match'].every((k) => badgeKeysA.includes(k)), `winner badges ${badgeKeysA}`);
      assert.ok(rB.newBadges.map((b) => b.key).includes('first_match'));

      const [fsA, fsB] = [A, B].map((c) => c.find('match:state', (p) => p.matchId === matchId && p.phase === 'finished'));
      assert.ok(fsA && fsB, 'final match:state delivered to both');
      for (const s of [fsA.payload, fsB.payload]) {
        assert.equal(s.status, 'finished');
        assert.equal(s.phaseEndsAt, null);
        assert.deepEqual(s.result, result);
      }
    });

    it('T9b profiles reflect the recorded result: XP, rank, stats, weekly, history (AC-04, FR-02)', { timeout: T }, async () => {
      const { result } = finished.A;
      const rA = result.players.find((p) => p.userId === userA.id);
      const rB = result.players.find((p) => p.userId === userB.id);
      const pA = await api('GET', '/api/profile', { token: userA.token });
      const pB = await api('GET', '/api/profile', { token: userB.token });
      assert.equal(pA.status, 200);
      assert.equal(pB.status, 200);
      assert.equal(pA.body.user.xp, rA.xpAfter, 'A profile XP equals xpAfter');
      assert.equal(pB.body.user.xp, rB.xpAfter, 'B profile XP equals xpAfter');
      assert.equal(pA.body.user.rank.tier, rA.tierAfter);
      assert.equal(typeof pA.body.user.rank.position, 'number');
      assert.ok(pA.body.user.rank.position < pB.body.user.rank.position, 'winner ranks above loser');
      assert.equal(pA.body.user.stats.matchesPlayed, 1);
      assert.equal(pA.body.user.stats.wins, 1);
      assert.equal(pA.body.user.stats.losses, 0);
      assert.equal(pA.body.user.stats.correctAnswers, questionCount);
      assert.equal(pA.body.user.stats.questionsAnswered, questionCount);
      assert.equal(pB.body.user.stats.matchesPlayed, 1);
      assert.equal(pB.body.user.stats.losses, 1);
      assert.equal(pB.body.user.stats.wins, 0);
      assert.equal(pA.body.weekly.xpEarned, rA.xpEarned);
      assert.equal(pA.body.weekly.matchesPlayed, 1);
      assert.equal(pA.body.weekly.wins, 1);
      assert.equal(pA.body.recentMatches[0].id, matchId);
      assert.equal(pA.body.recentMatches[0].status, 'finished');
      assert.equal(pA.body.recentMatches[0].winnerId, userA.id);
      assert.ok(pA.body.user.badges.map((b) => b.key).includes('first_win'));
      // Public view of the opponent has no email
      const pub = await api('GET', `/api/profile/${userB.id}`, { token: userA.token });
      assert.equal(pub.status, 200);
      assert.equal(pub.body.user.email, undefined);
      assert.equal(pub.body.user.xp, rB.xpAfter);
      // /api/auth/me agrees
      const me = await api('GET', '/api/auth/me', { token: userA.token });
      assert.equal(me.body.user.xp, rA.xpAfter);
    });

    it('T9c GET /api/matches/:id for the finished match exposes the review with correct answers', { timeout: T }, async () => {
      const res = await api('GET', `/api/matches/${matchId}`, { token: userA.token });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const m = res.body.match;
      assert.equal(m.status, 'finished');
      assert.equal(m.endReason, 'completed');
      assert.equal(m.winnerId, userA.id);
      assert.equal(m.questionCount, questionCount);
      assert.ok(Array.isArray(m.review));
      assert.equal(m.review.length, questionCount);
      for (const item of m.review) {
        assert.equal(item.correctIndex, fixture.answerKey.get(item.text), 'review correctIndex matches the admin fixture');
        assert.equal(item.answers[userA.id].correct, true);
        assert.equal(item.answers[userB.id].correct, false);
      }
      const stranger = await registerUser('nosy');
      const denied = await api('GET', `/api/matches/${matchId}`, { token: stranger.token });
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error.code, 'FORBIDDEN');
    });

    it('T10 leaderboards order players by XP and include both duelists (AC-05, FR-06, FR-07)', { timeout: T }, async () => {
      const { result } = finished.A;
      const rA = result.players.find((p) => p.userId === userA.id);
      const rB = result.players.find((p) => p.userId === userB.id);
      const g = await api('GET', '/api/leaderboard/global?limit=100', { token: userA.token });
      assert.equal(g.status, 200);
      const entries = g.body.entries;
      assert.ok(entries.length >= 2);
      for (let i = 1; i < entries.length; i += 1) {
        assert.ok(entries[i - 1].xp >= entries[i].xp, `entries sorted by xp desc at ${i}`);
        assert.equal(entries[i].position, entries[i - 1].position + 1, 'positions contiguous');
      }
      assert.equal(entries[0].position, 1);
      const iA = entries.findIndex((e) => e.userId === userA.id);
      const iB = entries.findIndex((e) => e.userId === userB.id);
      assert.ok(iA >= 0 && iB >= 0, 'both players listed');
      assert.ok(iA < iB, 'winner listed above loser');
      assert.equal(entries[iA].xp, rA.xpAfter);
      assert.equal(entries[iB].xp, rB.xpAfter);
      assert.equal(entries[iA].wins, 1);
      assert.equal(g.body.me.userId, userA.id);
      assert.equal(g.body.me.position, entries[iA].position, '`me` position equals the list position');
      assert.doesNotMatch(JSON.stringify(g.body), /correctIndex|passwordHash|email/);

      const w = await api('GET', '/api/leaderboard/weekly?limit=100', { token: userB.token });
      assert.equal(w.status, 200);
      assert.match(w.body.weekKey, /^\d{4}-W\d{2}$/);
      assert.ok(w.body.weekStart <= result.finishedAt && result.finishedAt <= w.body.weekEnd, 'match finished inside the reported week');
      const wA = w.body.entries.find((e) => e.userId === userA.id);
      const wB = w.body.entries.find((e) => e.userId === userB.id);
      assert.ok(wA && wB, 'weekly board lists both players');
      assert.equal(wA.xpEarned, rA.xpEarned);
      assert.equal(wB.xpEarned, rB.xpEarned);
      assert.ok(wA.position < wB.position);
      assert.equal(w.body.me.userId, userB.id);
      assert.equal(w.body.me.xpEarned, rB.xpEarned);
    });

    it('T9d after the match both users are free to queue again', { timeout: T }, async () => {
      const ready = await createClient(userA.token, 'A-again').connect();
      assert.equal(ready.activeMatchId, null, 'finished match is no longer the active match');
      const ack = await A.emit('queue:join', { categoryId: fixture.id });
      assert.equal(ack.ok, true, JSON.stringify(ack));
      assert.equal(ack.status, 'queued');
      const leave = await A.emit('queue:leave', {});
      assert.equal(leave.ok, true);
      assert.equal(leave.status, 'left');
      const left = await A.waitFor('queue:status', (p) => p.status === 'left');
      assert.equal(left.payload.categoryId, fixture.id);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('T7 + T12: authoritative countdown closes the question and advances; forfeit', () => {
    let fixture;
    let userA;
    let userB;
    let A;
    let B;
    let matchId;
    let xpAfterForfeit;

    before(async () => {
      fixture = await createCategory({ name: `RT Timer ${Date.now()}`, count: QUESTION_COUNT });
      userA = await registerUser('tick');
      userB = await registerUser('tock');
      A = createClient(userA.token, 'A');
      B = createClient(userB.token, 'B');
      await A.connect();
      await B.connect();
    }, { timeout: 30000 });

    it('T7 with nobody answering, the question closes at the deadline and play advances to the next question (AC-03, FR-04)', { timeout: 2 * QUESTION_MS + 15000 }, async () => {
      ({ matchId } = await startQueueMatch(A, B, fixture.id));
      const [qA, qB] = await Promise.all([waitQuestion(A, matchId, 0, 0), waitQuestion(B, matchId, 0, 0)]);
      const q = qA.payload;
      assert.deepEqual(sharedView(q), sharedView(qB.payload));
      assert.equal(q.phaseEndsAt - q.phaseStartedAt, QUESTION_MS);

      // Nobody answers. The server must move to reveal on its own.
      const [rA, rB] = await Promise.all([waitReveal(A, matchId, 0, 0), waitReveal(B, matchId, 0, 0)]);
      assert.ok(rA.payload.serverTime >= q.phaseEndsAt - 50, `reveal not before the deadline (server clock): ${rA.payload.serverTime - q.phaseEndsAt} ms`);
      assert.ok(rA.payload.phaseStartedAt <= q.phaseEndsAt + TIMER_SLACK_MS, `reveal within ${TIMER_SLACK_MS} ms after the deadline: ${rA.payload.phaseStartedAt - q.phaseEndsAt} ms`);
      assert.ok(rA.at - qA.at >= QUESTION_MS - 100, `client observed ~timeLimit between question and reveal (${rA.at - qA.at} ms)`);
      assert.deepEqual(sharedView(rA.payload), sharedView(rB.payload));
      assert.deepEqual(rA.payload.reveal.answers, {}, 'no answers recorded for an unanswered question');
      assert.equal(rA.payload.myAnswer, null);
      assert.equal(typeof rA.payload.reveal.correctIndex, 'number');
      for (const p of rA.payload.players) {
        assert.equal(p.score, 0);
        assert.equal(p.answeredCurrent, false);
      }

      // An answer after the close is rejected and does not score.
      const late = await A.emit('match:answer', { matchId, questionIndex: 0, optionIndex: 0 });
      assert.equal(late.ok, false);
      assert.equal(late.error.code, 'QUESTION_CLOSED');

      // Play advances to question 1 for both players after the reveal.
      const [n1A, n1B] = await Promise.all([waitQuestion(A, matchId, 1, 0, REVEAL_MS + TIMER_SLACK_MS), waitQuestion(B, matchId, 1, 0, REVEAL_MS + TIMER_SLACK_MS)]);
      assert.equal(n1A.payload.questionIndex, 1);
      assert.ok(n1A.payload.phaseStartedAt >= rA.payload.phaseEndsAt - 50);
      assert.ok(n1A.payload.phaseStartedAt <= rA.payload.phaseEndsAt + TIMER_SLACK_MS);
      assert.deepEqual(sharedView(n1A.payload), sharedView(n1B.payload));
      assert.notEqual(n1A.payload.question.text, q.question.text);
      assert.equal(playerOf(n1A.payload, userA.id).score, 0, 'the late answer did not score');
      // Sequence check: both players saw question0 -> reveal0 -> question1 in that order.
      for (const c of [A, B]) {
        const seq = c.all('match:state', (p) => p.matchId === matchId).map((e) => `${e.payload.phase}:${e.payload.questionIndex}`);
        assert.deepEqual(seq.slice(0, 4), ['countdown:-1', 'question:0', 'reveal:0', 'question:1'], `${c.label} phase sequence ${seq}`);
      }
    });

    it('T12 match:leave forfeits: the leaver loses, the opponent wins, participation XP is still granted', { timeout: T }, async () => {
      // Both players take part in question 1 (A wrong, B right); A then walks out during question 2.
      const q1B = B.find('match:state', isQuestion(matchId, 1)).payload;
      const ackB1 = await B.emit('match:answer', { matchId, questionIndex: 1, optionIndex: correctFor(fixture, q1B.question) });
      assert.equal(ackB1.accepted, true, JSON.stringify(ackB1));
      const ackA1 = await A.emit('match:answer', { matchId, questionIndex: 1, optionIndex: wrongFor(fixture, q1B.question) });
      assert.equal(ackA1.accepted, true, JSON.stringify(ackA1));
      await Promise.all([waitQuestion(A, matchId, 2, 0, REVEAL_MS + TIMER_SLACK_MS), waitQuestion(B, matchId, 2, 0, REVEAL_MS + TIMER_SLACK_MS)]);

      const mA = A.mark();
      const mB = B.mark();
      const ack = await A.emit('match:leave', { matchId });
      assert.equal(ack.ok, true, JSON.stringify(ack));
      assert.equal(ack.left, true);
      const [fA, fB] = await Promise.all([
        A.waitFor('match:finished', isFinished(matchId), { since: mA }),
        B.waitFor('match:finished', isFinished(matchId), { since: mB }),
      ]);
      assert.deepEqual(fA.payload, fB.payload);
      const { result } = fA.payload;
      assert.equal(result.endReason, 'forfeit');
      assert.equal(result.winnerId, userB.id);
      const rA = result.players.find((p) => p.userId === userA.id);
      const rB = result.players.find((p) => p.userId === userB.id);
      assert.equal(rA.outcome, 'loss');
      assert.equal(rB.outcome, 'win');
      assert.equal(rB.score, ackB1.score, 'score at the moment of forfeit is kept');
      assert.equal(rA.score, 0);
      assert.ok(rA.xpEarned >= 15, `leaver keeps participation XP (got ${rA.xpEarned}, breakdown ${JSON.stringify(rA.xpBreakdown)})`);
      assert.equal(rA.xpBreakdown[0].key, 'loss');
      assert.ok(rB.xpEarned >= 50, 'opponent gets the victory XP');
      assert.equal(rB.xpBreakdown[0].key, 'win');
      await sleep(200);
      assert.equal(A.all('match:finished', isFinished(matchId)).length, 1);
      assert.equal(B.all('match:finished', isFinished(matchId)).length, 1);
      const after = await A.emit('match:answer', { matchId, questionIndex: 1, optionIndex: 0 });
      assert.equal(after.ok, false);
      assert.equal(after.error.code, 'MATCH_NOT_ACTIVE');
      const rest = await api('GET', `/api/matches/${matchId}`, { token: userB.token });
      assert.equal(rest.body.match.status, 'finished');
      assert.equal(rest.body.match.endReason, 'forfeit');
      const pA = await api('GET', '/api/profile', { token: userA.token });
      assert.equal(pA.body.user.xp, rA.xpAfter);
      assert.equal(pA.body.user.stats.losses, 1);
      xpAfterForfeit = { A: rA.xpAfter, B: rB.xpAfter };
    });

    it('T12b a match nobody answered in is voided on leave: endReason "abandoned", no XP, no stats (anti-farming gate)', { timeout: T }, async () => {
      // Server behaviour (resultService participation gate) — stricter than CONTRACT §3.5 step 6, which
      // promises "forfeit" + participation XP unconditionally. Logged in coordination/realtime-tests.md.
      const second = await startQueueMatch(A, B, fixture.id);
      await Promise.all([waitQuestion(A, second.matchId, 0, 0), waitQuestion(B, second.matchId, 0, 0)]);
      const mA = A.mark();
      const mB = B.mark();
      const ack = await A.emit('match:leave', { matchId: second.matchId });
      assert.equal(ack.ok, true, JSON.stringify(ack));
      const [fA, fB] = await Promise.all([
        A.waitFor('match:finished', isFinished(second.matchId), { since: mA }),
        B.waitFor('match:finished', isFinished(second.matchId), { since: mB }),
      ]);
      assert.deepEqual(fA.payload, fB.payload);
      const { result } = fA.payload;
      assert.equal(result.endReason, 'abandoned');
      assert.equal(result.winnerId, null);
      assert.equal(result.draw, false);
      for (const r of result.players) {
        assert.equal(r.xpEarned, 0, 'no XP for a match without a single answer');
        assert.equal(r.outcome, null);
      }
      const finalA = A.find('match:state', (p) => p.matchId === second.matchId && p.phase === 'finished', mA);
      assert.ok(finalA, 'final match:state delivered');
      assert.equal(finalA.payload.status, 'abandoned');
      const pA = await api('GET', '/api/profile', { token: userA.token });
      const pB = await api('GET', '/api/profile', { token: userB.token });
      assert.equal(pA.body.user.xp, xpAfterForfeit.A, 'A XP unchanged');
      assert.equal(pB.body.user.xp, xpAfterForfeit.B, 'B XP unchanged');
      assert.equal(pA.body.user.stats.matchesPlayed, 1, 'void match not counted in stats');
      assert.equal(pB.body.user.stats.matchesPlayed, 1);
      const rest = await api('GET', `/api/matches/${second.matchId}`, { token: userA.token });
      assert.equal(rest.body.match.status, 'abandoned');
      assert.equal(rest.body.match.endReason, 'abandoned');
      // Both users are free again.
      const ready = await createClient(userB.token, 'B-after-void').connect();
      assert.equal(ready.activeMatchId, null);
    });

    it('T12c a player who never answered gets the loss on record but no XP; the opponent who played still wins XP', { timeout: T }, async () => {
      // Per-player participation rule (resultService: `participated = answeredCount > 0`).
      const third = await startQueueMatch(A, B, fixture.id);
      const [, qB] = await Promise.all([waitQuestion(A, third.matchId, 0, 0), waitQuestion(B, third.matchId, 0, 0)]);
      const ackB = await B.emit('match:answer', { matchId: third.matchId, questionIndex: 0, optionIndex: correctFor(fixture, qB.payload.question) });
      assert.equal(ackB.accepted, true);
      await A.waitFor('match:score', (p) => p.matchId === third.matchId && p.questionIndex === 0, { timeout: LIVE_UPDATE_BUDGET_MS });
      const mA = A.mark();
      const left = await A.emit('match:leave', { matchId: third.matchId });
      assert.equal(left.ok, true);
      const { result } = (await A.waitFor('match:finished', isFinished(third.matchId), { since: mA })).payload;
      assert.equal(result.endReason, 'forfeit');
      assert.equal(result.winnerId, userB.id);
      const rA = result.players.find((p) => p.userId === userA.id);
      const rB = result.players.find((p) => p.userId === userB.id);
      assert.equal(rA.outcome, 'loss');
      assert.equal(rA.xpEarned, 0, 'no XP without a single answer');
      assert.deepEqual(rA.xpBreakdown, []);
      assert.equal(rA.xpAfter, rA.xpBefore);
      assert.equal(rB.outcome, 'win');
      assert.ok(rB.xpEarned >= 60, 'winner: victory + correct answer XP');
      const pA = await api('GET', '/api/profile', { token: userA.token });
      assert.equal(pA.body.user.xp, xpAfterForfeit.A, 'A XP unchanged');
      assert.equal(pA.body.user.stats.matchesPlayed, 2, 'the loss is still recorded in stats');
      assert.equal(pA.body.user.stats.losses, 2);
      const pB = await api('GET', '/api/profile', { token: userB.token });
      assert.equal(pB.body.user.xp, rB.xpAfter);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('T8 + T11: reconnect recovery, room isolation and multi-tab delivery', () => {
    let fixture;
    let userA;
    let userB;
    let userC;
    let A;
    let B;
    let B2;
    let A2;
    let C;
    let matchId;
    let ackB0;
    let chosenB;

    before(async () => {
      fixture = await createCategory({ name: `RT Reconnect ${Date.now()}`, count: QUESTION_COUNT });
      userA = await registerUser('stay');
      userB = await registerUser('drop');
      userC = await registerUser('spy');
      A = createClient(userA.token, 'A');
      B = createClient(userB.token, 'B');
      C = createClient(userC.token, 'C');
      await A.connect();
      await B.connect();
      await C.connect();
    }, { timeout: 30000 });

    it('T11 a non-participant cannot attach to or answer in the match, and receives none of its events', { timeout: T }, async () => {
      ({ matchId } = await startQueueMatch(A, B, fixture.id));
      await Promise.all([waitQuestion(A, matchId, 0, 0), waitQuestion(B, matchId, 0, 0)]);
      const join = await C.emit('match:join', { matchId });
      assert.equal(join.ok, false);
      assert.equal(join.error.code, 'NOT_PARTICIPANT');
      const ans = await C.emit('match:answer', { matchId, questionIndex: 0, optionIndex: 0 });
      assert.equal(ans.ok, false);
      assert.equal(ans.error.code, 'NOT_PARTICIPANT');
      const leave = await C.emit('match:leave', { matchId });
      assert.equal(leave.ok, false);
      assert.equal(leave.error.code, 'NOT_PARTICIPANT');
      assert.equal(C.all('match:state').length + C.all('match:score').length + C.all('match:presence').length, 0, 'spy saw no match traffic');
      const rest = await api('GET', `/api/matches/${matchId}`, { token: userC.token });
      assert.equal(rest.status, 403);
    });

    it('T8 a player who disconnects mid-question is flagged to the opponent and resumes with the authoritative state on reconnect (NFR-04)', { timeout: T }, async () => {
      const qB = B.find('match:state', isQuestion(matchId, 0)).payload;
      chosenB = correctFor(fixture, qB.question);
      ackB0 = await B.emit('match:answer', { matchId, questionIndex: 0, optionIndex: chosenB });
      assert.equal(ackB0.accepted, true, JSON.stringify(ackB0));

      const mA = A.mark();
      B.disconnect();
      const gone = await A.waitFor('match:presence', (p) => p.matchId === matchId && p.userId === userB.id && p.connected === false, { since: mA });
      assert.equal(typeof gone.payload.serverTime, 'number');

      // "New tab" for B with the same credentials.
      B2 = createClient(userB.token, 'B2');
      const mA2 = A.mark();
      const ready = await B2.connect();
      assert.equal(ready.activeMatchId, matchId, 'session:ready points the returning player at the live match');
      const resumed = await B2.waitFor('match:state', (p) => p.matchId === matchId);
      const s = resumed.payload;
      assert.equal(s.status, 'active');
      assert.equal(s.phase, 'question');
      assert.equal(s.questionIndex, 0);
      assert.equal(s.question.text, qB.question.text, 'same question as before the drop');
      assert.equal(s.question.endsAt, qB.question.endsAt, 'deadline unchanged by the reconnect');
      assert.deepEqual(s.myAnswer, { optionIndex: chosenB, correct: true, points: ackB0.points, timeMs: ackB0.timeMs }, 'own answer restored');
      assert.equal(playerOf(s, userB.id).score, ackB0.score, 'score survives the disconnect (persisted)');
      assert.equal(playerOf(s, userB.id).answeredCurrent, true);
      assert.equal(playerOf(s, userB.id).connected, true);
      assert.equal(playerOf(s, userA.id).connected, true);
      assert.doesNotMatch(JSON.stringify(s), /correctIndex/);
      const back = await A.waitFor('match:presence', (p) => p.matchId === matchId && p.userId === userB.id && p.connected === true, { since: mA2 });
      assert.ok(back.at >= gone.at);

      // The restored session cannot double-answer...
      const dup = await B2.emit('match:answer', { matchId, questionIndex: 0, optionIndex: (chosenB + 1) % 4 });
      assert.equal(dup.accepted, false);
      assert.equal(dup.duplicate, true);
      assert.equal(dup.score, ackB0.score);
      // ...and the opponent's scoreboard is consistent with what B2 sees.
      const mB2 = B2.mark();
      const ackA0 = await A.emit('match:answer', { matchId, questionIndex: 0, optionIndex: wrongFor(fixture, qB.question) });
      assert.equal(ackA0.accepted, true);
      const live = await B2.waitFor('match:score', (p) => p.matchId === matchId && p.questionIndex === 0, { since: mB2, timeout: LIVE_UPDATE_BUDGET_MS });
      assert.equal(playerOf(live.payload, userA.id).score, ackA0.score);
      assert.equal(playerOf(live.payload, userB.id).score, ackB0.score);
      assert.equal(live.payload.allAnswered, true);
      await Promise.all([waitReveal(A, matchId, 0, 0), waitReveal(B2, matchId, 0, 0)]);
    });

    it('T8b a second tab of the same user is attached automatically and both tabs receive live events (CONTRACT §3.1)', { timeout: T }, async () => {
      A2 = createClient(userA.token, 'A2');
      const ready = await A2.connect();
      assert.equal(ready.activeMatchId, matchId);
      const snap = await A2.waitFor('match:state', (p) => p.matchId === matchId);
      assert.equal(snap.payload.status, 'active');

      const [q1A, q1A2, q1B2] = await Promise.all([waitQuestion(A, matchId, 1, 0), waitQuestion(A2, matchId, 1, 0), waitQuestion(B2, matchId, 1, 0)]);
      assert.deepEqual(sharedView(q1A.payload), sharedView(q1A2.payload), 'both tabs get the same snapshot');
      assert.deepEqual(sharedView(q1A.payload), sharedView(q1B2.payload));

      const mA = A.mark();
      const mA2 = A2.mark();
      const ackB1 = await B2.emit('match:answer', { matchId, questionIndex: 1, optionIndex: correctFor(fixture, q1B2.payload.question) });
      assert.equal(ackB1.accepted, true, JSON.stringify(ackB1));
      const [sA, sA2] = await Promise.all([
        A.waitFor('match:score', (p) => p.matchId === matchId && p.questionIndex === 1, { since: mA, timeout: LIVE_UPDATE_BUDGET_MS }),
        A2.waitFor('match:score', (p) => p.matchId === matchId && p.questionIndex === 1, { since: mA2, timeout: LIVE_UPDATE_BUDGET_MS }),
      ]);
      assert.deepEqual(sA.payload.players, sA2.payload.players);
      assert.equal(playerOf(sA.payload, userB.id).score, ackB1.score);

      // Answering from tab 2 counts for the user, and tab 1 then sees it as a duplicate.
      const ackA1 = await A2.emit('match:answer', { matchId, questionIndex: 1, optionIndex: wrongFor(fixture, q1A2.payload.question) });
      assert.equal(ackA1.accepted, true);
      const dup = await A.emit('match:answer', { matchId, questionIndex: 1, optionIndex: 0 });
      assert.equal(dup.duplicate, true);
      await Promise.all([waitReveal(A, matchId, 1, 0), waitReveal(A2, matchId, 1, 0), waitReveal(B2, matchId, 1, 0)]);
    });

    it('T8c the resumed player finishes the match normally; final result is identical on every socket', { timeout: QUESTION_MS + 15000 }, async () => {
      const [q2A, q2B2] = await Promise.all([waitQuestion(A, matchId, 2, 0), waitQuestion(B2, matchId, 2, 0)]);
      await A.emit('match:answer', { matchId, questionIndex: 2, optionIndex: wrongFor(fixture, q2A.payload.question) });
      await B2.emit('match:answer', { matchId, questionIndex: 2, optionIndex: correctFor(fixture, q2B2.payload.question) });
      const [fA, fA2, fB2] = await Promise.all([
        A.waitFor('match:finished', isFinished(matchId), { timeout: REVEAL_MS + 5000 }),
        A2.waitFor('match:finished', isFinished(matchId), { timeout: REVEAL_MS + 5000 }),
        B2.waitFor('match:finished', isFinished(matchId), { timeout: REVEAL_MS + 5000 }),
      ]);
      assert.deepEqual(fA.payload, fA2.payload);
      assert.deepEqual(fA.payload, fB2.payload);
      const { result } = fA.payload;
      assert.equal(result.endReason, 'completed');
      assert.equal(result.winnerId, userB.id, 'the player who dropped and came back wins with 3 correct answers');
      const rB = result.players.find((p) => p.userId === userB.id);
      assert.equal(rB.correctCount, QUESTION_COUNT);
      const profile = await api('GET', '/api/profile', { token: userB.token });
      assert.equal(profile.body.user.xp, rB.xpAfter);
      assert.equal(profile.body.user.stats.questionsAnswered, QUESTION_COUNT, 'answers given before the disconnect were not lost');
      // The original (dropped) socket of B never received a finished event — it was gone.
      assert.equal(B.all('match:finished').length, 0);
      // And C still saw nothing.
      assert.equal(C.all('match:state').length + C.all('match:score').length + C.all('match:finished').length, 0);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('T13 AC-06 + T14 private rooms + queue edge cases', () => {
    let userA;
    let userB;
    let A;
    let B;

    before(async () => {
      userA = await registerUser('host');
      userB = await registerUser('guest');
      A = createClient(userA.token, 'A');
      B = createClient(userB.token, 'B');
      await A.connect();
      await B.connect();
    }, { timeout: 30000 });

    it('queue:join on a category without questions is refused with NO_QUESTIONS; unknown id with VALIDATION_ERROR/NOT_FOUND', { timeout: T }, async () => {
      const empty = await createCategory({ name: `RT Empty ${Date.now()}`, count: 0 });
      const ack = await A.emit('queue:join', { categoryId: empty.id });
      assert.equal(ack.ok, false);
      assert.equal(ack.error.code, 'NO_QUESTIONS');
      const bad = await A.emit('queue:join', { categoryId: 'nope' });
      assert.equal(bad.ok, false);
      assert.equal(bad.error.code, 'VALIDATION_ERROR');
      const missing = await A.emit('queue:join', { categoryId: new mongoose.Types.ObjectId().toString() });
      assert.equal(missing.ok, false);
      assert.ok(['NOT_FOUND', 'VALIDATION_ERROR'].includes(missing.error.code), missing.error.code);
      assert.equal((await A.emit('queue:leave', {})).ok, true, 'leaving while not queued is harmless');
    });

    it('T13 a question added by an admin is used by the very next match in that category (AC-06)', { timeout: 2 * T }, async () => {
      // Category with fewer questions than MATCH_QUESTION_COUNT → the match uses all of them.
      const fixture = await createCategory({ name: `RT Fresh ${Date.now()}`, count: QUESTION_COUNT - 1 });
      const first = await startQueueMatch(A, B, fixture.id);
      assert.equal(first.countdown.A.questionCount, QUESTION_COUNT - 1, 'match uses every available question');
      const texts1 = [];
      for (let i = 0; i < QUESTION_COUNT - 1; i += 1) {
        const [qA, qB] = await Promise.all([waitQuestion(A, first.matchId, i, 0), waitQuestion(B, first.matchId, i, 0)]);
        assert.equal(qA.payload.question.text, qB.payload.question.text);
        texts1.push(qA.payload.question.text);
        const miss = wrongFor(fixture, qA.payload.question); // both wrong → deterministic draw
        await A.emit('match:answer', { matchId: first.matchId, questionIndex: i, optionIndex: miss });
        await B.emit('match:answer', { matchId: first.matchId, questionIndex: i, optionIndex: miss });
      }
      await Promise.all([A.waitFor('match:finished', isFinished(first.matchId), { timeout: REVEAL_MS + 5000 }), B.waitFor('match:finished', isFinished(first.matchId), { timeout: REVEAL_MS + 5000 })]);
      assert.deepEqual(new Set(texts1), new Set(fixture.questions.map((q) => q.text)));

      // Admin adds one more question; the next match must contain it (no restart, no cache).
      const added = await addQuestion(fixture, `${fixture.name} brand-new question?`);
      const cat = await api('GET', `/api/categories/${fixture.id}`, { token: userA.token });
      assert.equal(cat.body.category.questionCount, QUESTION_COUNT, 'questionCount reflects the new question immediately');

      const second = await startQueueMatch(A, B, fixture.id);
      assert.equal(second.countdown.A.questionCount, QUESTION_COUNT);
      const texts2 = [];
      for (let i = 0; i < QUESTION_COUNT; i += 1) {
        const [qA, qB] = await Promise.all([waitQuestion(A, second.matchId, i, 0), waitQuestion(B, second.matchId, i, 0)]);
        assert.deepEqual(sharedView(qA.payload), sharedView(qB.payload));
        texts2.push(qA.payload.question.text);
        if (qA.payload.question.text === added.text) {
          assert.deepEqual(qA.payload.question.options, ['Yes', 'No', 'Maybe'], 'new question delivered with its own options');
          assert.equal(qA.payload.question.difficulty, 'medium');
        }
        const miss = wrongFor(fixture, qA.payload.question);
        await A.emit('match:answer', { matchId: second.matchId, questionIndex: i, optionIndex: miss });
        await B.emit('match:answer', { matchId: second.matchId, questionIndex: i, optionIndex: miss });
      }
      assert.ok(texts2.includes(added.text), `new question "${added.text}" was selected for the next match`);
      const [fA] = await Promise.all([A.waitFor('match:finished', isFinished(second.matchId), { timeout: REVEAL_MS + 5000 }), B.waitFor('match:finished', isFinished(second.matchId), { timeout: REVEAL_MS + 5000 })]);
      assert.equal(fA.payload.result.draw, true, 'identical (wrong) answers → 0:0 draw');
      assert.equal(fA.payload.result.winnerId, null);
      assert.ok(fA.payload.result.players.every((p) => p.outcome === 'draw' && p.score === 0));
      assert.ok(fA.payload.result.players.every((p) => p.xpBreakdown[0].key === 'draw'), 'draw XP applied to both');
    });

    it('T14 private room: host creates, guest joins by code, both land in the same match', { timeout: T }, async () => {
      const fixture = await createCategory({ name: `RT Room ${Date.now()}`, count: QUESTION_COUNT });
      const mA = A.mark();
      const mB = B.mark();
      const created = await A.emit('room:create', { categoryId: fixture.id });
      assert.equal(created.ok, true, JSON.stringify(created));
      assert.match(created.code, /^[A-Z0-9]{6}$/);
      assert.equal(created.categoryId, fixture.id);
      const waiting = await A.waitFor('room:status', (p) => p.code === created.code && p.status === 'waiting', { since: mA });
      assert.equal(waiting.payload.categoryId, fixture.id);

      const own = await A.emit('room:join', { code: created.code });
      assert.equal(own.ok, false);
      assert.equal(own.error.code, 'ROOM_OWN');
      const nope = await B.emit('room:join', { code: 'ZZZZZZ' });
      assert.equal(nope.ok, false);
      assert.equal(nope.error.code, 'ROOM_NOT_FOUND');

      const joined = await B.emit('room:join', { code: created.code.toLowerCase() });
      assert.equal(joined.ok, true, JSON.stringify(joined));
      assert.match(joined.matchId, OBJECT_ID_RE);
      const matchId = joined.matchId;
      const [stA, stB] = await Promise.all([
        A.waitFor('room:status', (p) => p.code === created.code && p.status === 'started', { since: mA }),
        B.waitFor('room:status', (p) => p.code === created.code && p.status === 'started', { since: mB }),
      ]);
      assert.equal(stA.payload.matchId, matchId);
      assert.equal(stB.payload.matchId, matchId);
      const [cA, cB] = await Promise.all([
        A.waitFor('match:state', (p) => p.matchId === matchId && p.phase === 'countdown', { since: mA }),
        B.waitFor('match:state', (p) => p.matchId === matchId && p.phase === 'countdown', { since: mB }),
      ]);
      assert.deepEqual(sharedView(cA.payload), sharedView(cB.payload));
      assert.equal(cA.payload.category.id, fixture.id);
      const [qA, qB] = await Promise.all([waitQuestion(A, matchId, 0, 0), waitQuestion(B, matchId, 0, 0)]);
      assert.deepEqual(sharedView(qA.payload), sharedView(qB.payload));
      // Clean up quickly.
      const left = await B.emit('match:leave', { matchId });
      assert.equal(left.ok, true);
      await A.waitFor('match:finished', isFinished(matchId));
    });

    it('re-joining the queue while already queued is refused with ALREADY_QUEUED and never creates a second slot; leaving removes the entry', { timeout: T }, async () => {
      const fixture = await createCategory({ name: `RT Queue ${Date.now()}`, count: 1 });
      const first = await A.emit('queue:join', { categoryId: fixture.id });
      assert.equal(first.status, 'queued');
      const again = await A.emit('queue:join', { categoryId: fixture.id });
      assert.equal(again.ok, false, `second queue:join must not succeed; got ${JSON.stringify(again)}`);
      assert.equal(again.error.code, 'ALREADY_QUEUED');
      const stats = await api('GET', '/api/admin/stats', { token: admin.token });
      assert.equal(stats.body.queueSize, 1, 'a user occupies exactly one queue slot');
      const ready = await createClient(userA.token, 'A-tab2').connect();
      assert.deepEqual(ready.queue && { categoryId: ready.queue.categoryId }, { categoryId: fixture.id }, 'session:ready reports queue membership on a second tab');
      const leave = await A.emit('queue:leave', {});
      assert.equal(leave.status, 'left');
      const after = await api('GET', '/api/admin/stats', { token: admin.token });
      assert.equal(after.body.queueSize, 0);
    });
  });
});
