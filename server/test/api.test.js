'use strict';

/**
 * SkillDuels — backend HTTP integration tests (contract: docs/CONTRACT.md §2, spec FR-01/02/06/07/08/09, NFR-03).
 *
 * Real stack, no mocks: `createServer()` from server/src/server.js listening on an ephemeral port,
 * backed by a real MongoDB (mongodb-memory-server, or `MONGO_URI_TEST` when set).
 *
 * Runs under either runner without changes:
 *   - Jest (project default):  cd server && npx jest --roots '<rootDir>/test'      (or `npm test` once
 *                               package.json jest.roots includes "<rootDir>/test")
 *   - node:test (zero config): cd server && node --test test/api.test.js
 *
 * Assertions use node:assert so the file is runner-agnostic. Fixtures that have no REST mutation route
 * by design (XP, weekly XP, finished matches) are inserted through the server's own Mongoose models.
 */

const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createServer } = require('../src/server');
const { User, Category, Question, Match, WeeklyScore } = require('../src/models');
const { weekBounds } = require('../src/utils/time');

// ---------------------------------------------------------------------------------------------
// Runner adapter (Jest globals vs node:test). Keep this the only runner-specific code.
// ---------------------------------------------------------------------------------------------
// Jest injects `jest` into module scope (not globalThis); JEST_WORKER_ID is set in every Jest worker.
// eslint-disable-next-line no-undef
const isJest = typeof jest !== 'undefined' || Boolean(process.env.JEST_WORKER_ID) || typeof globalThis.beforeAll === 'function';
const runner = isJest
  ? {
      describe: globalThis.describe,
      test: globalThis.test,
      before: (fn, ms) => globalThis.beforeAll(fn, ms),
      after: (fn, ms) => globalThis.afterAll(fn, ms),
    }
  : (() => {
      // eslint-disable-next-line global-require
      const nt = require('node:test');
      return {
        describe: nt.describe,
        test: nt.test,
        before: (fn, ms) => nt.before(fn, { timeout: ms }),
        after: (fn, ms) => nt.after(fn, { timeout: ms }),
      };
    })();
const { describe, test, before, after } = runner;

// ---------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------
const JWT_SECRET = 'api-test-secret';
const ADMIN = { email: 'admin@api-test.local', password: 'Admin123!', username: 'rootadmin' };
const PASSWORD = 'Password123!';
const BADGE_KEYS = [
  'first_match', 'first_win', 'five_wins', 'perfect_match', 'win_streak_3',
  'daily_streak_3', 'daily_streak_7', 'veteran_25', 'sharpshooter',
];
const TIER_FOR = (xp) => (xp >= 12000 ? 'Master' : xp >= 7000 ? 'Diamond' : xp >= 3500 ? 'Platinum' : xp >= 1500 ? 'Gold' : xp >= 500 ? 'Silver' : 'Bronze');
const newId = () => new mongoose.Types.ObjectId().toString();
const BOOT_TIMEOUT_MS = 180_000; // first run may download the mongod binary

// ---------------------------------------------------------------------------------------------
// Shared harness state
// ---------------------------------------------------------------------------------------------
const ctx = { mongod: null, server: null, baseUrl: '', admin: null };

async function api(method, path, { token, body, headers = {}, rawBody } = {}) {
  const init = { method, headers: { ...headers } };
  if (token) init.headers.authorization = `Bearer ${token}`;
  const canHaveBody = !['GET', 'HEAD'].includes(method);
  if (rawBody !== undefined && canHaveBody) {
    init.headers['content-type'] = init.headers['content-type'] || 'application/json';
    init.body = rawBody;
  } else if (body !== undefined && canHaveBody) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${ctx.baseUrl}${path}`, init);
  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { __nonJson: text };
    }
  }
  return { status: res.status, body: json, text, headers: res.headers };
}
const get = (path, token) => api('GET', path, { token });
const post = (path, body, token) => api('POST', path, { body, token });
const put = (path, body, token) => api('PUT', path, { body, token });
const patch = (path, body, token) => api('PATCH', path, { body, token });
const del = (path, token) => api('DELETE', path, { token });

let seq = 0;
const uniq = () => `${(seq += 1)}${Math.random().toString(36).slice(2, 6)}`; // short: usernames are capped at 20 chars

async function registerUser(overrides = {}) {
  const u = uniq();
  const body = { username: `u${u}`, email: `u${u}@api-test.local`, password: PASSWORD, ...overrides };
  const res = await post('/api/auth/register', body);
  assert.equal(res.status, 201, `register fixture failed: ${res.status} ${res.text}`);
  return { ...body, token: res.body.token, user: res.body.user, id: res.body.user.id };
}

async function login(email, password) {
  const res = await post('/api/auth/login', { email, password });
  assert.equal(res.status, 200, `login fixture failed: ${res.status} ${res.text}`);
  return res.body;
}

async function createCategory(overrides = {}) {
  const res = await post('/api/admin/categories', { name: `Cat ${uniq()}`, description: 'fixture', ...overrides }, ctx.admin.token);
  assert.equal(res.status, 201, `category fixture failed: ${res.status} ${res.text}`);
  return res.body.category;
}

const questionBody = (categoryId, overrides = {}) => ({
  categoryId,
  text: `What is the answer to question ${uniq()}?`,
  options: ['Alpha', 'Beta', 'Gamma', 'Delta'],
  correctIndex: 1,
  ...overrides,
});

async function createQuestion(categoryId, overrides = {}) {
  const res = await post('/api/admin/questions', questionBody(categoryId, overrides), ctx.admin.token);
  assert.equal(res.status, 201, `question fixture failed: ${res.status} ${res.text}`);
  return res.body.question;
}

/** Inserts a match directly (there is intentionally no REST route that creates matches). */
async function insertMatch({ players, status = 'finished', categoryId, categoryName = 'Fixture', finishedAt = new Date(), questionCount = 2 }) {
  const questions = Array.from({ length: questionCount }, (_, i) => ({
    questionId: new mongoose.Types.ObjectId(),
    text: `Fixture question ${i + 1}`,
    options: ['A', 'B', 'C', 'D'],
    correctIndex: 1,
    difficulty: 'easy',
    explanation: 'Because B',
    timeLimitMs: 15000,
  }));
  const [p1, p2] = players;
  const finished = status === 'finished';
  const doc = await Match.create({
    status,
    mode: 'queue',
    categoryId: categoryId || new mongoose.Types.ObjectId(),
    categoryName,
    questions,
    players: [
      { userId: p1.id, username: p1.username, xpBefore: 0, score: 250, correctCount: 2, outcome: finished ? 'win' : null, xpEarned: finished ? 90 : 0 },
      { userId: p2.id, username: p2.username, xpBefore: 0, score: 100, correctCount: 1, outcome: finished ? 'loss' : null, xpEarned: finished ? 25 : 0 },
    ],
    playerIds: [p1.id, p2.id],
    answers: [
      { userId: p1.id, questionIndex: 0, optionIndex: 1, correct: true, points: 130, timeMs: 2000, answeredAt: new Date() },
      { userId: p2.id, questionIndex: 0, optionIndex: 2, correct: false, points: 0, timeMs: 3000, answeredAt: new Date() },
    ],
    winnerId: finished ? p1.id : null,
    draw: false,
    endReason: finished ? 'completed' : null,
    startedAt: new Date(finishedAt.getTime() - 60_000),
    finishedAt: finished ? finishedAt : null,
    weekKey: finished ? weekBounds(finishedAt).weekKey : null,
  });
  return doc;
}

/** Re-signs a real server token with modified claims, keeping every other claim (iss/aud/...) intact. */
const resign = (token, claims, secret = JWT_SECRET) => {
  const { header, payload } = jwt.decode(token, { complete: true });
  return jwt.sign({ ...payload, ...claims }, secret, { algorithm: header.alg });
};

const assertError = (res, status, code, detailKeys) => {
  assert.equal(res.status, status, `expected ${status} got ${res.status}: ${res.text}`);
  assert.ok(res.body && res.body.error, `missing error envelope: ${res.text}`);
  assert.equal(res.body.error.code, code);
  assert.equal(typeof res.body.error.message, 'string');
  if (detailKeys) {
    assert.ok(res.body.error.details && typeof res.body.error.details === 'object', `missing details: ${res.text}`);
    for (const k of detailKeys) assert.ok(k in res.body.error.details, `details.${k} missing in ${res.text}`);
  }
};

const assertUserShape = (user) => {
  assert.equal(typeof user.id, 'string');
  assert.match(user.id, /^[a-f\d]{24}$/i);
  assert.equal(typeof user.username, 'string');
  assert.ok(['player', 'admin'].includes(user.role));
  assert.equal(typeof user.xp, 'number');
  assert.ok(user.rank && typeof user.rank === 'object');
  assert.equal(user.rank.tier, TIER_FOR(user.xp));
  assert.ok(Array.isArray(user.badges));
  for (const k of ['matchesPlayed', 'wins', 'losses', 'draws', 'correctAnswers', 'questionsAnswered', 'currentWinStreak', 'bestWinStreak', 'dailyStreak']) {
    assert.equal(typeof user.stats[k], 'number', `stats.${k}`);
  }
  assert.equal(typeof user.createdAt, 'number');
  for (const forbidden of ['_id', '__v', 'password', 'passwordHash', 'usernameLower']) {
    assert.ok(!(forbidden in user), `user must not expose ${forbidden}`);
  }
};

// =============================================================================================
describe('SkillDuels HTTP API (integration, real MongoDB)', () => {
  before(async () => {
    let mongoUri = process.env.MONGO_URI_TEST;
    if (!mongoUri) {
      ctx.mongod = await MongoMemoryServer.create();
      mongoUri = ctx.mongod.getUri('skillduels_api_test');
    }
    ctx.server = await createServer({
      configOverrides: {
        NODE_ENV: 'test',
        MONGO_URI: mongoUri,
        JWT_SECRET,
        JWT_EXPIRES_IN: '1h',
        ADMIN_EMAIL: ADMIN.email,
        ADMIN_PASSWORD: ADMIN.password,
        ADMIN_USERNAME: ADMIN.username,
        LOG_LEVEL: 'error',
      },
    });
    const port = await ctx.server.listen(0);
    ctx.baseUrl = `http://127.0.0.1:${port}`;
    const session = await login(ADMIN.email, ADMIN.password); // admin was created by the ADMIN_* boot path
    ctx.admin = { ...ADMIN, token: session.token, user: session.user, id: session.user.id };
  }, BOOT_TIMEOUT_MS);

  after(async () => {
    if (ctx.server) await ctx.server.close({ disconnect: true });
    if (ctx.mongod) await ctx.mongod.stop();
  }, 60_000);

  // -------------------------------------------------------------------------------------------
  describe('health & envelope basics', () => {
    test('GET /api/health is public and reports a connected database', async () => {
      const res = await get('/api/health');
      assert.equal(res.status, 200);
      assert.equal(res.body.status, 'ok');
      assert.equal(res.body.db, 'connected');
      assert.ok(Number.isInteger(res.body.uptimeSec) && res.body.uptimeSec >= 0);
      assert.ok(Math.abs(res.body.serverTime - Date.now()) < 5_000, 'serverTime is epoch ms close to now');
      assert.equal(res.headers.get('x-powered-by'), null, 'x-powered-by must be disabled');
    });

    test('unknown /api route returns a 404 JSON envelope', async () => {
      const res = await get('/api/definitely-not-a-route');
      assertError(res, 404, 'NOT_FOUND');
    });

    test('malformed JSON body returns 400 VALIDATION_ERROR; oversized body returns 413', async () => {
      const res = await api('POST', '/api/auth/register', { rawBody: '{"username": "oops",' });
      assertError(res, 400, 'VALIDATION_ERROR');
      const big = await api('POST', '/api/auth/register', { body: { username: 'big', email: 'big@api-test.local', password: 'x'.repeat(300 * 1024) } });
      assert.equal(big.status, 413, big.text.slice(0, 200));
      assert.equal(big.body.error.code, 'VALIDATION_ERROR');
    });

    test('CORS allow-list: configured origin is echoed, unknown origins are not; helmet headers present', async () => {
      const allowed = await api('GET', '/api/health', { headers: { origin: 'http://localhost:5173' } });
      assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:5173');
      assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');
      const denied = await api('GET', '/api/health', { headers: { origin: 'http://evil.example' } });
      assert.equal(denied.headers.get('access-control-allow-origin'), null, 'unknown origin must not be allowed');
      assert.equal(denied.headers.get('x-content-type-options'), 'nosniff');
    });

    test('admin bootstrap via ADMIN_EMAIL/ADMIN_PASSWORD produced an admin account', async () => {
      assert.equal(ctx.admin.user.role, 'admin');
      assert.equal(ctx.admin.user.username, ADMIN.username);
      const me = await get('/api/auth/me', ctx.admin.token);
      assert.equal(me.status, 200);
      assert.equal(me.body.user.role, 'admin');
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('auth: register (FR-01)', () => {
    test('201 with token + public user; defaults are player/0 XP/Bronze; email normalised', async () => {
      const u = uniq();
      const res = await post('/api/auth/register', { username: `Ada_${u}`, email: `Ada.${u}@Example.COM`, password: PASSWORD });
      assert.equal(res.status, 201, res.text);
      assert.equal(typeof res.body.token, 'string');
      const { user } = res.body;
      assertUserShape(user);
      assert.equal(user.username, `Ada_${u}`, 'username case is preserved');
      assert.equal(user.email, `ada.${u}@example.com`, 'email is lower-cased');
      assert.equal(user.role, 'player');
      assert.equal(user.xp, 0);
      assert.deepEqual(user.rank, { tier: 'Bronze', position: user.rank.position, nextTier: 'Silver', nextTierXp: 500 });
      assert.ok(Number.isInteger(user.rank.position) && user.rank.position >= 1);
      assert.deepEqual(user.badges, []);
      assert.equal(user.stats.matchesPlayed, 0);
      assert.equal(user.stats.lastPlayedAt, null);
    });

    test('JWT is HS256 signed with JWT_SECRET, payload { sub, role, iat, exp } honouring JWT_EXPIRES_IN', async () => {
      const { token, user } = await registerUser();
      const header = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
      assert.equal(header.alg, 'HS256');
      const payload = jwt.verify(token, JWT_SECRET);
      assert.equal(payload.sub, user.id);
      assert.equal(payload.role, 'player');
      assert.equal(payload.exp - payload.iat, 3600);
    });

    test('client cannot set role or xp at registration (mass-assignment guard)', async () => {
      const u = uniq();
      const res = await post('/api/auth/register', { username: `h${u}`, email: `h${u}@api-test.local`, password: PASSWORD, role: 'admin', xp: 99999, badges: [{ key: 'first_win' }] });
      assert.equal(res.status, 201, res.text);
      assert.equal(res.body.user.role, 'player');
      assert.equal(res.body.user.xp, 0);
      assert.deepEqual(res.body.user.badges, []);
      const admin = await get('/api/admin/stats', res.body.token);
      assertError(admin, 403, 'FORBIDDEN');
    });

    test('validation: every bad field is named in details (400 VALIDATION_ERROR)', async () => {
      const all = await post('/api/auth/register', {});
      assertError(all, 400, 'VALIDATION_ERROR', ['username', 'email', 'password']);

      const cases = [
        [{ username: 'ab' }, 'username'],
        [{ username: 'a'.repeat(21) }, 'username'],
        [{ username: 'has space' }, 'username'],
        [{ username: 'dash-name' }, 'username'],
        [{ email: 'not-an-email' }, 'email'],
        [{ email: 'missing@tld' }, 'email'],
        [{ password: 'short7!' }, 'password'],
        [{ password: 12345678 }, 'password'],
      ];
      for (const [override, field] of cases) {
        const u = uniq();
        const res = await post('/api/auth/register', { username: `ok${u}`, email: `ok${u}@api-test.local`, password: PASSWORD, ...override });
        assertError(res, 400, 'VALIDATION_ERROR', [field]);
        assert.deepEqual(Object.keys(res.body.error.details), [field], `only ${field} should be reported for ${JSON.stringify(override)}`);
      }
    });

    test('duplicates are 409 CONFLICT and case-insensitive for both username and email', async () => {
      const first = await registerUser();
      const sameUser = await post('/api/auth/register', { username: first.username.toUpperCase(), email: `x${uniq()}@api-test.local`, password: PASSWORD });
      assertError(sameUser, 409, 'CONFLICT', ['username']);
      assert.ok(!('email' in sameUser.body.error.details));

      const sameEmail = await post('/api/auth/register', { username: `y${uniq()}`, email: first.email.toUpperCase(), password: PASSWORD });
      assertError(sameEmail, 409, 'CONFLICT', ['email']);
      assert.ok(!('username' in sameEmail.body.error.details));

      const both = await post('/api/auth/register', { username: first.username, email: first.email, password: PASSWORD });
      assertError(both, 409, 'CONFLICT', ['username', 'email']);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('auth: login & me (FR-01, NFR-03)', () => {
    let u;
    before(async () => {
      u = await registerUser();
    });

    test('login by email (any case) and by username returns a fresh token + user', async () => {
      const byEmail = await post('/api/auth/login', { email: u.email.toUpperCase(), password: u.password });
      assert.equal(byEmail.status, 200, byEmail.text);
      assert.equal(typeof byEmail.body.token, 'string');
      assert.equal(byEmail.body.user.id, u.id);
      assert.equal(byEmail.body.user.email, u.email);
      assertUserShape(byEmail.body.user);

      const byUsername = await post('/api/auth/login', { email: u.username, password: u.password });
      assert.equal(byUsername.status, 200, byUsername.text);
      assert.equal(byUsername.body.user.id, u.id);
      assert.equal(jwt.verify(byUsername.body.token, JWT_SECRET).sub, u.id);
    });

    test('wrong password / unknown identifier → 401 UNAUTHORIZED; missing fields → 400', async () => {
      assertError(await post('/api/auth/login', { email: u.email, password: 'Wrong-password-1' }), 401, 'UNAUTHORIZED');
      assertError(await post('/api/auth/login', { email: `ghost${uniq()}@api-test.local`, password: PASSWORD }), 401, 'UNAUTHORIZED');
      assertError(await post('/api/auth/login', { email: u.email }), 400, 'VALIDATION_ERROR', ['password']);
      assertError(await post('/api/auth/login', { password: PASSWORD }), 400, 'VALIDATION_ERROR', ['email']);
      assertError(await post('/api/auth/login', {}), 400, 'VALIDATION_ERROR', ['email', 'password']);
    });

    test('login error does not reveal whether the account exists (identical message)', async () => {
      const a = await post('/api/auth/login', { email: u.email, password: 'Wrong-password-1' });
      const b = await post('/api/auth/login', { email: `ghost${uniq()}@api-test.local`, password: 'Wrong-password-1' });
      assert.equal(a.body.error.message, b.body.error.message);
    });

    test('GET /api/auth/me returns the caller including email', async () => {
      const res = await get('/api/auth/me', u.token);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.body.user.id, u.id);
      assert.equal(res.body.user.email, u.email);
      assertUserShape(res.body.user);
    });

    test('token edge cases → 401: missing, non-bearer scheme, garbage, wrong secret, expired, deleted user', async () => {
      assertError(await get('/api/auth/me'), 401, 'UNAUTHORIZED');
      assertError(await api('GET', '/api/auth/me', { headers: { authorization: `Basic ${u.token}` } }), 401, 'UNAUTHORIZED');
      assertError(await api('GET', '/api/auth/me', { headers: { authorization: 'Bearer' } }), 401, 'UNAUTHORIZED');
      assertError(await get('/api/auth/me', 'not.a.jwt'), 401, 'UNAUTHORIZED');

      const wrongSecret = resign(u.token, {}, 'some-other-secret');
      assertError(await get('/api/auth/me', wrongSecret), 401, 'UNAUTHORIZED');

      const now = Math.floor(Date.now() / 1000);
      const expired = resign(u.token, { iat: now - 3600, exp: now - 60 });
      assertError(await get('/api/auth/me', expired), 401, 'UNAUTHORIZED');

      const unknownSubject = resign(u.token, { sub: newId() });
      assertError(await get('/api/auth/me', unknownSubject), 401, 'UNAUTHORIZED');

      const tamperedAlgNone = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${u.token.split('.')[1]}.`;
      assertError(await get('/api/auth/me', tamperedAlgNone), 401, 'UNAUTHORIZED');

      const ghost = await registerUser();
      await User.deleteOne({ _id: ghost.id });
      assertError(await get('/api/auth/me', ghost.token), 401, 'UNAUTHORIZED');
    });

    test('a correctly signed token with a forged admin role claim is not trusted (role comes from the DB)', async () => {
      const forged = resign(u.token, { role: 'admin' });
      assert.equal(jwt.verify(forged, JWT_SECRET).role, 'admin', 'sanity: forged token verifies');
      const res = await get('/api/admin/stats', forged);
      assertError(res, 403, 'FORBIDDEN');
      const me = await get('/api/auth/me', forged);
      assert.equal(me.status, 200);
      assert.equal(me.body.user.role, 'player', 'role reported from the DB, not the token');
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('route protection sweep (NFR-03: every /api route except register/login/health needs a token; /api/admin/** needs role admin)', () => {
    const oid = newId();
    const PLAYER_ROUTES = [
      ['GET', '/api/auth/me'],
      ['GET', '/api/categories'],
      ['GET', `/api/categories/${oid}`],
      ['GET', '/api/leaderboard/global'],
      ['GET', '/api/leaderboard/weekly'],
      ['GET', '/api/profile'],
      ['GET', '/api/profile/history'],
      ['GET', `/api/profile/${oid}`],
      ['GET', `/api/matches/${oid}`],
      ['GET', '/api/badges'],
    ];
    const ADMIN_ROUTES = [
      ['GET', '/api/admin/categories'],
      ['POST', '/api/admin/categories'],
      ['PUT', `/api/admin/categories/${oid}`],
      ['DELETE', `/api/admin/categories/${oid}`],
      ['GET', '/api/admin/questions'],
      ['GET', `/api/admin/questions/${oid}`],
      ['POST', '/api/admin/questions'],
      ['POST', '/api/admin/questions/bulk'],
      ['PUT', `/api/admin/questions/${oid}`],
      ['DELETE', `/api/admin/questions/${oid}`],
      ['GET', '/api/admin/users'],
      ['PATCH', `/api/admin/users/${oid}/role`],
      ['GET', '/api/admin/stats'],
    ];
    let player;
    before(async () => {
      player = await registerUser();
    });

    test('every protected route → 401 UNAUTHORIZED without a token', async () => {
      for (const [method, path] of [...PLAYER_ROUTES, ...ADMIN_ROUTES]) {
        const res = await api(method, path, { body: {} });
        assertError(res, 401, 'UNAUTHORIZED');
      }
    });

    test('every /api/admin/** route → 403 FORBIDDEN with a player token', async () => {
      for (const [method, path] of ADMIN_ROUTES) {
        const res = await api(method, path, { token: player.token, body: {} });
        assertError(res, 403, 'FORBIDDEN');
      }
    });

    test('player routes are reachable with a player token (never 401/403)', async () => {
      for (const [method, path] of PLAYER_ROUTES) {
        const res = await api(method, path, { token: player.token });
        assert.ok(![401, 403].includes(res.status), `${method} ${path} → ${res.status} ${res.text}`);
        assert.ok(res.status < 500, `${method} ${path} → ${res.status} ${res.text}`);
      }
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('admin: category CRUD (FR-08, FR-09)', () => {
    let player;
    before(async () => {
      player = await registerUser();
    });

    test('POST creates with generated slug, questionCount 0, isActive true', async () => {
      const name = `Logical Reasoning ${uniq()}`;
      const res = await post('/api/admin/categories', { name, description: 'Puzzles', icon: '🧩' }, ctx.admin.token);
      assert.equal(res.status, 201, res.text);
      const c = res.body.category;
      assert.match(c.id, /^[a-f\d]{24}$/i);
      assert.equal(c.name, name);
      assert.equal(c.slug, name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''));
      assert.equal(c.description, 'Puzzles');
      assert.equal(c.icon, '🧩');
      assert.equal(c.questionCount, 0);
      assert.equal(c.isActive, true);
      assert.equal(typeof c.createdAt, 'number');
      assert.equal(typeof c.updatedAt, 'number');
      assert.ok(!('_id' in c));
    });

    test('POST validation: missing/short name, bad isActive, long description → 400 with details', async () => {
      assertError(await post('/api/admin/categories', {}, ctx.admin.token), 400, 'VALIDATION_ERROR', ['name']);
      assertError(await post('/api/admin/categories', { name: 'A' }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['name']);
      assertError(await post('/api/admin/categories', { name: 'x'.repeat(61) }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['name']);
      assertError(await post('/api/admin/categories', { name: `Ok ${uniq()}`, isActive: 'yes' }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['isActive']);
      assertError(await post('/api/admin/categories', { name: `Ok ${uniq()}`, description: 'd'.repeat(301) }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['description']);
    });

    test('duplicate names are 409 CONFLICT (case/whitespace-insensitive)', async () => {
      const name = `Aptitude ${uniq()}`;
      await createCategory({ name });
      assertError(await post('/api/admin/categories', { name: name.toUpperCase() }, ctx.admin.token), 409, 'CONFLICT', ['name']);
      assertError(await post('/api/admin/categories', { name: `  ${name}  ` }, ctx.admin.token), 409, 'CONFLICT', ['name']);
    });

    test('GET /api/admin/categories includes inactive ones; player GET /api/categories excludes them', async () => {
      const active = await createCategory();
      const inactive = await createCategory({ isActive: false });
      assert.equal(inactive.isActive, false);

      const adminList = await get('/api/admin/categories', ctx.admin.token);
      assert.equal(adminList.status, 200);
      const adminIds = adminList.body.categories.map((c) => c.id);
      assert.ok(adminIds.includes(active.id) && adminIds.includes(inactive.id));

      const playerList = await get('/api/categories', player.token);
      assert.equal(playerList.status, 200);
      const playerIds = playerList.body.categories.map((c) => c.id);
      assert.ok(playerIds.includes(active.id));
      assert.ok(!playerIds.includes(inactive.id), 'inactive category leaked to players');
      assert.ok(playerList.body.categories.every((c) => c.isActive === true));
      const names = playerList.body.categories.map((c) => c.name);
      assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)), 'player list sorted by name');

      const one = await get(`/api/categories/${active.id}`, player.token);
      assert.equal(one.status, 200);
      assert.equal(one.body.category.id, active.id);
      assertError(await get(`/api/categories/${inactive.id}`, player.token), 404, 'NOT_FOUND');
      assertError(await get(`/api/categories/${newId()}`, player.token), 404, 'NOT_FOUND');
      assertError(await get('/api/categories/not-an-id', player.token), 400, 'VALIDATION_ERROR');
    });

    test('PUT updates a subset of fields, regenerates slug on rename, rejects clashes and bad values', async () => {
      const a = await createCategory({ name: `Alpha ${uniq()}` });
      const b = await createCategory({ name: `Beta ${uniq()}` });

      const renamed = await put(`/api/admin/categories/${a.id}`, { name: `Gamma ${a.name.slice(-5)}`, description: 'Updated' }, ctx.admin.token);
      assert.equal(renamed.status, 200, renamed.text);
      assert.equal(renamed.body.category.name, `Gamma ${a.name.slice(-5)}`);
      assert.equal(renamed.body.category.slug, `gamma-${a.name.slice(-5).toLowerCase()}`);
      assert.equal(renamed.body.category.description, 'Updated');
      assert.equal(renamed.body.category.isActive, true, 'untouched fields preserved');

      const deactivated = await put(`/api/admin/categories/${a.id}`, { isActive: false }, ctx.admin.token);
      assert.equal(deactivated.status, 200);
      assert.equal(deactivated.body.category.isActive, false);
      assert.equal(deactivated.body.category.name, renamed.body.category.name, 'name preserved on partial update');

      assertError(await put(`/api/admin/categories/${a.id}`, { name: b.name.toLowerCase() }, ctx.admin.token), 409, 'CONFLICT', ['name']);
      assertError(await put(`/api/admin/categories/${a.id}`, { isActive: 'nope' }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['isActive']);
      assertError(await put(`/api/admin/categories/${a.id}`, { description: 42 }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['description']);
      assertError(await put(`/api/admin/categories/${a.id}`, { name: 'A' }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['name']);
      assertError(await put(`/api/admin/categories/${newId()}`, { name: `Zeta ${uniq()}` }, ctx.admin.token), 404, 'NOT_FOUND');
      assertError(await put('/api/admin/categories/xyz', { name: `Zeta ${uniq()}` }, ctx.admin.token), 400, 'VALIDATION_ERROR');
    });

    test('[D1] PUT rejects a non-string name with 400 instead of silently ignoring it (CONTRACT §1.2)', async () => {
      const a = await createCategory();
      const res = await put(`/api/admin/categories/${a.id}`, { name: 123 }, ctx.admin.token);
      assertError(res, 400, 'VALIDATION_ERROR', ['name']);
    });

    test('DELETE cascades to questions and reports the count; repeat → 404', async () => {
      const c = await createCategory();
      await createQuestion(c.id);
      await createQuestion(c.id);
      const res = await del(`/api/admin/categories/${c.id}`, ctx.admin.token);
      assert.equal(res.status, 200, res.text);
      assert.deepEqual(res.body, { deleted: true, questionsDeleted: 2 });
      assert.equal(await Question.countDocuments({ categoryId: c.id }), 0);
      assertError(await del(`/api/admin/categories/${c.id}`, ctx.admin.token), 404, 'NOT_FOUND');
      assertError(await get(`/api/categories/${c.id}`, player.token), 404, 'NOT_FOUND');
      assertError(await del('/api/admin/categories/bad', ctx.admin.token), 400, 'VALIDATION_ERROR');
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('admin: question CRUD (FR-08, FR-09, AC-06)', () => {
    let cat;
    let other;
    let player;
    before(async () => {
      cat = await createCategory({ name: `Technical ${uniq()}` });
      other = await createCategory({ name: `General ${uniq()}` });
      player = await registerUser();
    });

    test('POST creates with contract defaults (timeLimitMs 15000, isActive true, valid difficulty) and echoes correctIndex to admins', async () => {
      const body = questionBody(cat.id, { explanation: 'Beta is right' });
      const res = await post('/api/admin/questions', body, ctx.admin.token);
      assert.equal(res.status, 201, res.text);
      const q = res.body.question;
      assert.match(q.id, /^[a-f\d]{24}$/i);
      assert.equal(q.categoryId, cat.id);
      assert.equal(q.text, body.text);
      assert.deepEqual(q.options, body.options);
      assert.equal(q.correctIndex, 1);
      assert.ok(['easy', 'medium', 'hard'].includes(q.difficulty));
      assert.equal(q.explanation, 'Beta is right');
      assert.equal(q.timeLimitMs, 15000);
      assert.equal(q.isActive, true);
      assert.equal(typeof q.createdAt, 'number');
    });

    test('POST honours explicit difficulty/timeLimitMs/isActive and trims strings', async () => {
      const res = await post('/api/admin/questions', questionBody(cat.id, { text: '  Trim me?  ', options: [' Yes ', 'No'], correctIndex: 0, difficulty: 'hard', timeLimitMs: 5000, isActive: false }), ctx.admin.token);
      assert.equal(res.status, 201, res.text);
      assert.equal(res.body.question.text, 'Trim me?');
      assert.deepEqual(res.body.question.options, ['Yes', 'No']);
      assert.equal(res.body.question.difficulty, 'hard');
      assert.equal(res.body.question.timeLimitMs, 5000);
      assert.equal(res.body.question.isActive, false);
    });

    test('POST validation matrix → 400 VALIDATION_ERROR naming the field', async () => {
      const cases = [
        [{}, ['categoryId', 'text', 'options', 'correctIndex']],
        [{ options: ['only one'] }, ['options']],
        [{ options: ['1', '2', '3', '4', '5', '6', '7'] }, ['options']],
        [{ options: ['dup', 'DUP'] }, ['options']],
        [{ options: ['a', ''] }, ['options']],
        [{ options: 'not-an-array' }, ['options']],
        [{ correctIndex: 4 }, ['correctIndex']],
        [{ correctIndex: -1 }, ['correctIndex']],
        [{ correctIndex: 1.5 }, ['correctIndex']],
        [{ correctIndex: 'abc' }, ['correctIndex']],
        [{ difficulty: 'insane' }, ['difficulty']],
        [{ timeLimitMs: 4999 }, ['timeLimitMs']],
        [{ timeLimitMs: 60001 }, ['timeLimitMs']],
        [{ timeLimitMs: 'fast' }, ['timeLimitMs']],
        [{ text: 'ab' }, ['text']],
        [{ text: 'x'.repeat(501) }, ['text']],
        [{ explanation: 'e'.repeat(501) }, ['explanation']],
        [{ isActive: 'true' }, ['isActive']],
        [{ categoryId: 'not-an-id' }, ['categoryId']],
      ];
      for (const [override, fields] of cases) {
        const body = Object.keys(override).length ? questionBody(cat.id, override) : {};
        const res = await post('/api/admin/questions', body, ctx.admin.token);
        assertError(res, 400, 'VALIDATION_ERROR', fields);
      }
      const unknownCat = await post('/api/admin/questions', questionBody(newId()), ctx.admin.token);
      assert.ok([400, 404].includes(unknownCat.status), `unknown categoryId → ${unknownCat.status} ${unknownCat.text}`);
      assert.ok(['VALIDATION_ERROR', 'NOT_FOUND'].includes(unknownCat.body.error.code));
    });

    test('[D2] correctIndex must be an integer: null / "" / true / [] are rejected, not coerced to 0 or 1', async () => {
      // Number(null) === 0, Number('') === 0, Number(true) === 1, Number([]) === 0 — a client sending `null`
      // (e.g. "no answer selected") would silently publish option 0 as the correct answer.
      for (const bad of [null, '', true, []]) {
        const created = await post('/api/admin/questions', questionBody(cat.id, { correctIndex: bad }), ctx.admin.token);
        assertError(created, 400, 'VALIDATION_ERROR', ['correctIndex']);
      }
      const q = await createQuestion(cat.id, { correctIndex: 2 });
      const updated = await put(`/api/admin/questions/${q.id}`, { correctIndex: null }, ctx.admin.token);
      assertError(updated, 400, 'VALIDATION_ERROR', ['correctIndex']);
      assert.equal((await get(`/api/admin/questions/${q.id}`, ctx.admin.token)).body.question.correctIndex, 2, 'answer must be unchanged');
    });

    test('GET list supports categoryId/difficulty/isActive/search filters and pagination', async () => {
      const tag = `needle${uniq()}`;
      const q1 = await createQuestion(cat.id, { text: `${tag} first question?`, difficulty: 'easy' });
      const q2 = await createQuestion(cat.id, { text: `${tag} second question?`, difficulty: 'hard' });
      const q3 = await createQuestion(cat.id, { text: `${tag} third (inactive)?`, difficulty: 'easy', isActive: false });
      await createQuestion(other.id, { text: `${tag} in another category?`, difficulty: 'easy' });

      const byCat = await get(`/api/admin/questions?categoryId=${cat.id}&search=${tag}`, ctx.admin.token);
      assert.equal(byCat.status, 200, byCat.text);
      assert.deepEqual(byCat.body.questions.map((q) => q.id).sort(), [q1.id, q2.id, q3.id].sort());
      assert.equal(byCat.body.total, 3);
      assert.equal(byCat.body.page, 1);
      assert.ok(byCat.body.questions.every((q) => q.categoryId === cat.id && 'correctIndex' in q));

      const easy = await get(`/api/admin/questions?categoryId=${cat.id}&search=${tag}&difficulty=easy`, ctx.admin.token);
      assert.deepEqual(easy.body.questions.map((q) => q.id).sort(), [q1.id, q3.id].sort());

      const inactiveOnly = await get(`/api/admin/questions?categoryId=${cat.id}&search=${tag}&isActive=false`, ctx.admin.token);
      assert.deepEqual(inactiveOnly.body.questions.map((q) => q.id), [q3.id]);

      const activeOnly = await get(`/api/admin/questions?categoryId=${cat.id}&search=${tag}&isActive=true`, ctx.admin.token);
      assert.deepEqual(activeOnly.body.questions.map((q) => q.id).sort(), [q1.id, q2.id].sort());

      const searchCi = await get(`/api/admin/questions?search=${tag.toUpperCase()}%20SECOND`, ctx.admin.token);
      assert.deepEqual(searchCi.body.questions.map((q) => q.id), [q2.id], 'search is case-insensitive substring');

      const page1 = await get(`/api/admin/questions?search=${tag}&limit=2&page=1`, ctx.admin.token);
      assert.equal(page1.body.questions.length, 2);
      assert.equal(page1.body.limit, 2);
      assert.equal(page1.body.total, 4);
      const page2 = await get(`/api/admin/questions?search=${tag}&limit=2&page=2`, ctx.admin.token);
      assert.equal(page2.body.questions.length, 2);
      assert.equal(page2.body.page, 2);
      const idsAcrossPages = [...page1.body.questions, ...page2.body.questions].map((q) => q.id);
      assert.equal(new Set(idsAcrossPages).size, 4, 'pages do not overlap');
      const page3 = await get(`/api/admin/questions?search=${tag}&limit=2&page=3`, ctx.admin.token);
      assert.equal(page3.body.questions.length, 0);

      const capped = await get('/api/admin/questions?limit=1000', ctx.admin.token);
      assert.ok(capped.body.limit <= 100, 'limit is capped');
      const bogus = await get('/api/admin/questions?page=-3&limit=abc', ctx.admin.token);
      assert.equal(bogus.status, 200);
      assert.equal(bogus.body.page, 1);

      assertError(await get('/api/admin/questions?categoryId=nope', ctx.admin.token), 400, 'VALIDATION_ERROR');
      assertError(await get('/api/admin/questions?difficulty=nightmare', ctx.admin.token), 400, 'VALIDATION_ERROR');
    });

    test('GET by id → 200 / 404 / 400', async () => {
      const q = await createQuestion(cat.id);
      const res = await get(`/api/admin/questions/${q.id}`, ctx.admin.token);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body.question, q);
      assertError(await get(`/api/admin/questions/${newId()}`, ctx.admin.token), 404, 'NOT_FOUND');
      assertError(await get('/api/admin/questions/zzz', ctx.admin.token), 400, 'VALIDATION_ERROR');
    });

    test('PUT updates a subset, re-validates correctIndex against (possibly shrunk) options, can move category', async () => {
      const q = await createQuestion(cat.id, { options: ['A', 'B', 'C', 'D'], correctIndex: 3 });
      const upd = await put(`/api/admin/questions/${q.id}`, { text: 'Edited text?', difficulty: 'easy' }, ctx.admin.token);
      assert.equal(upd.status, 200, upd.text);
      assert.equal(upd.body.question.text, 'Edited text?');
      assert.equal(upd.body.question.difficulty, 'easy');
      assert.equal(upd.body.question.correctIndex, 3, 'untouched fields preserved');
      assert.ok(upd.body.question.updatedAt >= q.updatedAt);

      assertError(await put(`/api/admin/questions/${q.id}`, { options: ['A', 'B'] }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['correctIndex']);
      const ok = await put(`/api/admin/questions/${q.id}`, { options: ['A', 'B'], correctIndex: 0 }, ctx.admin.token);
      assert.equal(ok.status, 200, ok.text);
      assert.deepEqual(ok.body.question.options, ['A', 'B']);
      assert.equal(ok.body.question.correctIndex, 0);

      assertError(await put(`/api/admin/questions/${q.id}`, { correctIndex: 2 }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['correctIndex']);
      assertError(await put(`/api/admin/questions/${q.id}`, { timeLimitMs: 100 }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['timeLimitMs']);
      assertError(await put(`/api/admin/questions/${q.id}`, { categoryId: newId() }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['categoryId']);

      const moved = await put(`/api/admin/questions/${q.id}`, { categoryId: other.id }, ctx.admin.token);
      assert.equal(moved.status, 200, moved.text);
      assert.equal(moved.body.question.categoryId, other.id);

      assertError(await put(`/api/admin/questions/${newId()}`, { text: 'Nobody home?' }, ctx.admin.token), 404, 'NOT_FOUND');
      assertError(await put('/api/admin/questions/bad', { text: 'Nobody home?' }, ctx.admin.token), 400, 'VALIDATION_ERROR');
    });

    test('bulk insert is all-or-nothing and reports per-index errors', async () => {
      const before = (await get(`/api/admin/questions?categoryId=${cat.id}`, ctx.admin.token)).body.total;
      const bad = await post('/api/admin/questions/bulk', { questions: [questionBody(cat.id), questionBody(cat.id, { correctIndex: 9 })] }, ctx.admin.token);
      assertError(bad, 400, 'VALIDATION_ERROR', ['1']);
      assert.ok(!('0' in bad.body.error.details), 'valid rows are not reported as errors');
      assert.equal((await get(`/api/admin/questions?categoryId=${cat.id}`, ctx.admin.token)).body.total, before, 'nothing inserted on partial failure');

      assertError(await post('/api/admin/questions/bulk', { questions: [] }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['questions']);
      assertError(await post('/api/admin/questions/bulk', {}, ctx.admin.token), 400, 'VALIDATION_ERROR', ['questions']);
      assertError(await post('/api/admin/questions/bulk', { questions: [questionBody(newId())] }, ctx.admin.token), 400, 'VALIDATION_ERROR');

      const good = await post('/api/admin/questions/bulk', { questions: [questionBody(cat.id), questionBody(cat.id, { difficulty: 'hard' }), questionBody(other.id)] }, ctx.admin.token);
      assert.equal(good.status, 201, good.text);
      assert.equal(good.body.inserted, 3);
      assert.equal(good.body.questions.length, 3);
      assert.ok(good.body.questions.every((q) => /^[a-f\d]{24}$/i.test(q.id) && 'correctIndex' in q));
      assert.equal((await get(`/api/admin/questions?categoryId=${cat.id}`, ctx.admin.token)).body.total, before + 2);
    });

    test('DELETE removes the question; repeat → 404; bad id → 400', async () => {
      const q = await createQuestion(cat.id);
      const res = await del(`/api/admin/questions/${q.id}`, ctx.admin.token);
      assert.equal(res.status, 200);
      assert.deepEqual(res.body, { deleted: true });
      assertError(await get(`/api/admin/questions/${q.id}`, ctx.admin.token), 404, 'NOT_FOUND');
      assertError(await del(`/api/admin/questions/${q.id}`, ctx.admin.token), 404, 'NOT_FOUND');
      assertError(await del('/api/admin/questions/bad', ctx.admin.token), 400, 'VALIDATION_ERROR');
    });

    test('category.questionCount counts active questions only and updates immediately (AC-06 data freshness)', async () => {
      const c = await createCategory();
      const count = async () => (await get(`/api/categories/${c.id}`, player.token)).body.category.questionCount;
      assert.equal(await count(), 0);
      const q1 = await createQuestion(c.id);
      const q2 = await createQuestion(c.id);
      await createQuestion(c.id, { isActive: false });
      assert.equal(await count(), 2);
      await put(`/api/admin/questions/${q1.id}`, { isActive: false }, ctx.admin.token);
      assert.equal(await count(), 1);
      await del(`/api/admin/questions/${q2.id}`, ctx.admin.token);
      assert.equal(await count(), 0);
      const adminView = (await get('/api/admin/categories', ctx.admin.token)).body.categories.find((x) => x.id === c.id);
      assert.equal(adminView.questionCount, 0);
      const playerList = (await get('/api/categories', player.token)).body.categories.find((x) => x.id === c.id);
      assert.equal(playerList.questionCount, 0);
    });

    test('players never receive correctIndex through any player-facing route', async () => {
      await createQuestion(cat.id);
      const paths = ['/api/categories', `/api/categories/${cat.id}`, '/api/badges', '/api/profile', `/api/profile/${player.id}`, '/api/profile/history', '/api/leaderboard/global', '/api/leaderboard/weekly', '/api/auth/me'];
      for (const p of paths) {
        const res = await get(p, player.token);
        assert.equal(res.status, 200, `${p} → ${res.status} ${res.text}`);
        assert.ok(!res.text.includes('correctIndex'), `${p} leaks correctIndex`);
        assert.ok(!res.text.includes('passwordHash'), `${p} leaks passwordHash`);
      }
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('leaderboards (FR-06, FR-07, AC-05)', () => {
    const users = {};
    before(async () => {
      // XP has no REST mutation route by design (it is awarded by the match engine), so inject it.
      users.gold = await registerUser();
      users.goldWins = await registerUser();
      users.silver = await registerUser();
      users.bronze = await registerUser();
      users.observer = await registerUser();
      await User.updateOne({ _id: users.gold.id }, { $set: { xp: 1600, 'stats.wins': 1, 'stats.matchesPlayed': 4 } });
      await User.updateOne({ _id: users.goldWins.id }, { $set: { xp: 1600, 'stats.wins': 3, 'stats.matchesPlayed': 5 } });
      await User.updateOne({ _id: users.silver.id }, { $set: { xp: 700, 'stats.wins': 0, 'stats.matchesPlayed': 1 } });
    });

    const fetchAll = async (token, board = 'global') => {
      const first = await get(`/api/leaderboard/${board}?limit=100&page=1`, token);
      assert.equal(first.status, 200, first.text);
      assert.ok(first.body.total <= 100, 'this suite expects fewer than 100 users; raise limit handling if it grows');
      return first.body;
    };

    test('global board: ordered by xp desc, wins desc; 1-based contiguous positions; tiers derived from xp', async () => {
      const board = await fetchAll(users.observer.token);
      assert.ok(Array.isArray(board.entries) && board.entries.length >= 5);
      assert.equal(board.page, 1);
      assert.equal(board.limit, 100);
      assert.equal(board.total, await User.countDocuments());
      assert.equal(board.entries.length, board.total);
      board.entries.forEach((e, i) => {
        assert.equal(e.position, i + 1);
        assert.match(e.userId, /^[a-f\d]{24}$/i);
        assert.equal(typeof e.username, 'string');
        assert.equal(e.tier, TIER_FOR(e.xp));
        assert.equal(typeof e.wins, 'number');
        assert.equal(typeof e.matchesPlayed, 'number');
        if (i > 0) {
          const prev = board.entries[i - 1];
          assert.ok(prev.xp > e.xp || (prev.xp === e.xp && prev.wins >= e.wins), `ordering violated at position ${e.position}`);
        }
      });
      const pos = (id) => board.entries.find((e) => e.userId === id).position;
      assert.ok(pos(users.goldWins.id) < pos(users.gold.id), 'tie on xp broken by wins desc');
      assert.ok(pos(users.gold.id) < pos(users.silver.id));
      assert.ok(pos(users.silver.id) < pos(users.bronze.id));
      assert.ok(pos(users.bronze.id) < pos(users.observer.id), 'full tie (xp, wins) broken by createdAt asc — earlier account first');
      assert.equal(board.entries.find((e) => e.userId === users.gold.id).tier, 'Gold');
      assert.equal(board.entries.find((e) => e.userId === users.silver.id).tier, 'Silver');
      assert.equal(board.entries.find((e) => e.userId === users.bronze.id).tier, 'Bronze');
      assert.ok(!board.text || !board.text.includes('email'));
    });

    test('global board: `me` reflects the caller and matches the entry list; profile rank.position agrees', async () => {
      for (const who of ['silver', 'bronze', 'goldWins']) {
        const board = await fetchAll(users[who].token);
        assert.ok(board.me, 'me present');
        assert.equal(board.me.userId, users[who].id);
        const inList = board.entries.find((e) => e.userId === users[who].id);
        assert.deepEqual(board.me, inList, `me must equal the list entry for ${who}`);
        const me = await get('/api/auth/me', users[who].token);
        assert.equal(me.body.user.rank.position, inList.position, 'profile rank.position = leaderboard position');
        assert.equal(me.body.user.rank.tier, inList.tier);
      }
    });

    test('global board: pagination is stable and limit is capped', async () => {
      const p1 = await get('/api/leaderboard/global?limit=2&page=1', users.observer.token);
      const p2 = await get('/api/leaderboard/global?limit=2&page=2', users.observer.token);
      assert.equal(p1.status, 200);
      assert.equal(p1.body.entries.length, 2);
      assert.deepEqual(p1.body.entries.map((e) => e.position), [1, 2]);
      assert.deepEqual(p2.body.entries.map((e) => e.position), [3, 4]);
      assert.equal(p1.body.total, p2.body.total);
      assert.equal(p1.body.limit, 2);
      assert.equal(p2.body.page, 2);
      assert.equal(p1.body.entries[0].userId, users.goldWins.id, 'top of the board is the 1600xp/3-wins user');
      assert.equal(p1.body.entries[1].userId, users.gold.id);
      const capped = await get('/api/leaderboard/global?limit=5000', users.observer.token);
      assert.ok(capped.body.limit <= 100);
      const far = await get('/api/leaderboard/global?limit=10&page=999', users.observer.token);
      assert.equal(far.status, 200);
      assert.deepEqual(far.body.entries, []);
    });

    test('weekly board: ISO week window, empty `me` for users without matches this week', async () => {
      const res = await get('/api/leaderboard/weekly', users.observer.token);
      assert.equal(res.status, 200, res.text);
      assert.match(res.body.weekKey, /^\d{4}-W\d{2}$/);
      assert.equal(res.body.weekKey, weekBounds(new Date()).weekKey);
      assert.ok(res.body.weekStart < res.body.weekEnd);
      const start = new Date(res.body.weekStart);
      assert.equal(start.getUTCDay(), 1, 'week starts on Monday (UTC)');
      assert.equal(start.getUTCHours() + start.getUTCMinutes() + start.getUTCSeconds() + start.getUTCMilliseconds(), 0);
      assert.equal(res.body.weekEnd - res.body.weekStart, 7 * 24 * 3600 * 1000 - 1);
      assert.ok(res.body.weekStart <= Date.now() && Date.now() <= res.body.weekEnd);
      assert.ok(Array.isArray(res.body.entries));
      assert.equal(typeof res.body.total, 'number');
      assert.equal(res.body.me, null, 'observer has no weekly activity');
    });

    test('weekly board: ranks weekly xpEarned (wins tiebreak), excludes other weeks, `me` for participants', async () => {
      const { weekKey } = weekBounds(new Date());
      const lastWeek = weekBounds(new Date(Date.now() - 7 * 24 * 3600 * 1000)).weekKey;
      assert.notEqual(lastWeek, weekKey);
      await WeeklyScore.create([
        { userId: users.gold.id, weekKey, xpEarned: 300, matchesPlayed: 4, wins: 2 },
        { userId: users.goldWins.id, weekKey, xpEarned: 300, matchesPlayed: 5, wins: 3 },
        { userId: users.silver.id, weekKey, xpEarned: 50, matchesPlayed: 1, wins: 0 },
        { userId: users.bronze.id, weekKey: lastWeek, xpEarned: 999, matchesPlayed: 9, wins: 9 },
      ]);

      const board = await fetchAll(users.silver.token, 'weekly');
      const mine = board.entries.filter((e) => [users.gold.id, users.goldWins.id, users.silver.id, users.bronze.id].includes(e.userId));
      assert.deepEqual(mine.map((e) => e.userId), [users.goldWins.id, users.gold.id, users.silver.id], 'ordered by xpEarned desc then wins desc; last week excluded');
      board.entries.forEach((e, i) => {
        assert.equal(e.position, i + 1);
        assert.equal(typeof e.xpEarned, 'number');
        assert.equal(typeof e.matchesPlayed, 'number');
        assert.equal(typeof e.wins, 'number');
        assert.equal(typeof e.username, 'string');
        if (i > 0) {
          const prev = board.entries[i - 1];
          assert.ok(prev.xpEarned > e.xpEarned || (prev.xpEarned === e.xpEarned && prev.wins >= e.wins));
        }
      });
      assert.equal(board.total, await WeeklyScore.countDocuments({ weekKey }));
      assert.ok(board.me);
      assert.equal(board.me.xpEarned, 50);
      assert.equal(board.me.matchesPlayed, 1);
      assert.equal(board.me.wins, 0);
      assert.equal(board.me.position, board.entries.find((e) => e.userId === users.silver.id).position);

      const bronzeView = await get('/api/leaderboard/weekly', users.bronze.token);
      assert.equal(bronzeView.body.me, null, 'activity in a previous week does not count');

      const goldWinsView = await get('/api/leaderboard/weekly', users.goldWins.token);
      assert.equal(goldWinsView.body.me.position, 1);
      assert.equal(goldWinsView.body.me.xpEarned, 300);

      const p1 = await get('/api/leaderboard/weekly?limit=1&page=1', users.observer.token);
      const p2 = await get('/api/leaderboard/weekly?limit=1&page=2', users.observer.token);
      assert.deepEqual(p1.body.entries.map((e) => [e.position, e.userId]), [[1, users.goldWins.id]]);
      assert.deepEqual(p2.body.entries.map((e) => [e.position, e.userId]), [[2, users.gold.id]]);
      assert.equal(p1.body.limit, 1);
      assert.equal(p2.body.page, 2);
      assert.equal(p1.body.total, board.total);

      const profile = await get('/api/profile', users.gold.token);
      assert.equal(profile.status, 200);
      assert.deepEqual(profile.body.weekly, { weekKey, xpEarned: 300, matchesPlayed: 4, wins: 2 });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('profile, match history & statistics (FR-02, deliverable "player statistics")', () => {
    let p1;
    let p2;
    let p3;
    let finished;
    let older;
    let active;
    let cat;
    before(async () => {
      p1 = await registerUser();
      p2 = await registerUser();
      p3 = await registerUser();
      cat = await createCategory({ name: `History ${uniq()}` });
      older = await insertMatch({ players: [p1, p2], categoryId: cat.id, categoryName: cat.name, finishedAt: new Date(Date.now() - 3600_000) });
      finished = await insertMatch({ players: [p1, p2], categoryId: cat.id, categoryName: cat.name, finishedAt: new Date() });
      active = await insertMatch({ players: [p1, p3], status: 'active', categoryId: cat.id, categoryName: cat.name });
    });

    test('GET /api/profile returns user (with email), weekly block and recentMatches (newest first, finished only)', async () => {
      const res = await get('/api/profile', p1.token);
      assert.equal(res.status, 200, res.text);
      assertUserShape(res.body.user);
      assert.equal(res.body.user.id, p1.id);
      assert.equal(res.body.user.email, p1.email);
      assert.ok(Number.isInteger(res.body.user.rank.position) && res.body.user.rank.position >= 1);
      assert.match(res.body.weekly.weekKey, /^\d{4}-W\d{2}$/);
      for (const k of ['xpEarned', 'matchesPlayed', 'wins']) assert.equal(typeof res.body.weekly[k], 'number');
      assert.ok(Array.isArray(res.body.recentMatches));
      assert.ok(res.body.recentMatches.length <= 5);
      assert.deepEqual(res.body.recentMatches.map((m) => m.id), [finished.id, older.id], 'newest first; active match excluded');
      const m = res.body.recentMatches[0];
      assert.equal(m.status, 'finished');
      assert.deepEqual(m.category, { id: cat.id, name: cat.name });
      assert.equal(m.questionCount, 2);
      assert.equal(m.players.length, 2);
      assert.deepEqual(m.players.map((p) => p.userId), [p1.id, p2.id]);
      assert.equal(m.players[0].score, 250);
      assert.equal(m.players[0].correctCount, 2);
      assert.equal(m.players[0].xpEarned, 90);
      assert.equal(m.winnerId, p1.id);
      assert.equal(m.draw, false);
      assert.equal(m.endReason, 'completed');
      assert.equal(typeof m.startedAt, 'number');
      assert.equal(typeof m.finishedAt, 'number');
      assert.ok(!res.text.includes('correctIndex'), 'summaries never include answers');
    });

    test('GET /api/profile/history paginates newest-first', async () => {
      const all = await get('/api/profile/history', p1.token);
      assert.equal(all.status, 200, all.text);
      assert.equal(all.body.total, 2);
      assert.deepEqual(all.body.matches.map((m) => m.id), [finished.id, older.id]);
      assert.equal(all.body.page, 1);
      assert.equal(typeof all.body.limit, 'number');

      const page2 = await get('/api/profile/history?limit=1&page=2', p1.token);
      assert.equal(page2.body.matches.length, 1);
      assert.equal(page2.body.matches[0].id, older.id);
      assert.equal(page2.body.page, 2);
      assert.equal(page2.body.limit, 1);
      assert.equal(page2.body.total, 2);

      const empty = await get('/api/profile/history', p3.token);
      assert.equal(empty.body.total, 0);
      assert.deepEqual(empty.body.matches, []);

      const capped = await get('/api/profile/history?limit=100000', p1.token);
      assert.equal(capped.status, 200);
      assert.ok(capped.body.limit <= 100, 'history limit is capped');
    });

    test('GET /api/profile/:userId is public within the app but hides email from other players', async () => {
      const other = await get(`/api/profile/${p1.id}`, p2.token);
      assert.equal(other.status, 200, other.text);
      assert.equal(other.body.user.id, p1.id);
      assert.ok(!('email' in other.body.user), 'email must not be exposed to other players');
      assertUserShape(other.body.user);
      assert.equal(other.body.recentMatches.length, 2);

      const self = await get(`/api/profile/${p1.id}`, p1.token);
      assert.equal(self.body.user.email, p1.email);

      const asAdmin = await get(`/api/profile/${p1.id}`, ctx.admin.token);
      assert.equal(asAdmin.body.user.email, p1.email, 'admins may see email');

      assertError(await get(`/api/profile/${newId()}`, p2.token), 404, 'NOT_FOUND');
      assertError(await get('/api/profile/not-an-id', p2.token), 400, 'VALIDATION_ERROR');
    });

    test('GET /api/matches/:id — participants & admins only; review (answers) only once finished', async () => {
      const res = await get(`/api/matches/${finished.id}`, p1.token);
      assert.equal(res.status, 200, res.text);
      const m = res.body.match;
      assert.equal(m.id, finished.id);
      assert.equal(m.status, 'finished');
      assert.ok(Array.isArray(m.review) && m.review.length === 2);
      assert.equal(m.review[0].index, 0);
      assert.equal(m.review[0].text, 'Fixture question 1');
      assert.deepEqual(m.review[0].options, ['A', 'B', 'C', 'D']);
      assert.equal(m.review[0].correctIndex, 1);
      assert.equal(m.review[0].explanation, 'Because B');
      assert.deepEqual(m.review[0].answers[p1.id], { optionIndex: 1, correct: true, points: 130, timeMs: 2000 });
      assert.deepEqual(m.review[0].answers[p2.id], { optionIndex: 2, correct: false, points: 0, timeMs: 3000 });
      assert.deepEqual(m.review[1].answers, {});

      const asOpponent = await get(`/api/matches/${finished.id}`, p2.token);
      assert.equal(asOpponent.status, 200);
      const asAdmin = await get(`/api/matches/${finished.id}`, ctx.admin.token);
      assert.equal(asAdmin.status, 200);
      assertError(await get(`/api/matches/${finished.id}`, p3.token), 403, 'FORBIDDEN');
      assertError(await get(`/api/matches/${newId()}`, p1.token), 404, 'NOT_FOUND');
      assertError(await get('/api/matches/nope', p1.token), 400, 'VALIDATION_ERROR');

      const live = await get(`/api/matches/${active.id}`, p1.token);
      assert.equal(live.status, 200, live.text);
      assert.equal(live.body.match.status, 'active');
      assert.ok(!('review' in live.body.match), 'no review for an active match');
      assert.ok(!live.text.includes('correctIndex'), 'active match must not leak answers');
      assert.equal(live.body.match.winnerId, null);
      assert.equal(live.body.match.finishedAt, null);
    });

    test('GET /api/admin/users: search + pagination, includes email, never password hashes', async () => {
      const found = await get(`/api/admin/users?search=${p1.username}`, ctx.admin.token);
      assert.equal(found.status, 200, found.text);
      assert.equal(found.body.total, 1);
      assert.equal(found.body.users[0].id, p1.id);
      assert.equal(found.body.users[0].email, p1.email);
      assertUserShape(found.body.users[0]);
      assert.ok(!found.text.includes('passwordHash'));

      const byEmail = await get(`/api/admin/users?search=${encodeURIComponent(p2.email.toUpperCase())}`, ctx.admin.token);
      assert.equal(byEmail.body.total, 1);
      assert.equal(byEmail.body.users[0].id, p2.id);

      const page = await get('/api/admin/users?limit=2&page=1', ctx.admin.token);
      assert.equal(page.body.users.length, 2);
      assert.equal(page.body.limit, 2);
      assert.equal(page.body.page, 1);
      assert.equal(page.body.total, await User.countDocuments());

      const none = await get('/api/admin/users?search=zzz-no-such-user-zzz', ctx.admin.token);
      assert.equal(none.body.total, 0);
      assert.deepEqual(none.body.users, []);
    });

    test('PATCH /api/admin/users/:id/role promotes/demotes with immediate effect; self-demotion and bad roles rejected', async () => {
      const promoted = await patch(`/api/admin/users/${p3.id}/role`, { role: 'admin' }, ctx.admin.token);
      assert.equal(promoted.status, 200, promoted.text);
      assert.equal(promoted.body.user.id, p3.id);
      assert.equal(promoted.body.user.role, 'admin');
      assert.equal(promoted.body.user.email, p3.email);

      const withOldToken = await get('/api/admin/stats', p3.token);
      assert.equal(withOldToken.status, 200, 'role is read from the DB on each request, so promotion is immediate');
      const relogin = await login(p3.email, p3.password);
      assert.equal(relogin.user.role, 'admin');
      assert.equal(jwt.verify(relogin.token, JWT_SECRET).role, 'admin');

      const demoted = await patch(`/api/admin/users/${p3.id}/role`, { role: 'player' }, ctx.admin.token);
      assert.equal(demoted.status, 200, demoted.text);
      assert.equal(demoted.body.user.role, 'player');
      assertError(await get('/api/admin/stats', relogin.token), 403, 'FORBIDDEN');
      assertError(await get('/api/admin/stats', p3.token), 403, 'FORBIDDEN');

      const self = await patch(`/api/admin/users/${ctx.admin.id}/role`, { role: 'player' }, ctx.admin.token);
      assert.ok([400, 403].includes(self.status), `self-demotion must be refused, got ${self.status} ${self.text}`);
      assert.ok(['VALIDATION_ERROR', 'FORBIDDEN'].includes(self.body.error.code));
      assert.equal((await get('/api/auth/me', ctx.admin.token)).body.user.role, 'admin');

      assertError(await patch(`/api/admin/users/${p3.id}/role`, { role: 'superuser' }, ctx.admin.token), 400, 'VALIDATION_ERROR', ['role']);
      assertError(await patch(`/api/admin/users/${p3.id}/role`, {}, ctx.admin.token), 400, 'VALIDATION_ERROR', ['role']);
      assertError(await patch(`/api/admin/users/${newId()}/role`, { role: 'admin' }, ctx.admin.token), 404, 'NOT_FOUND');
      assertError(await patch('/api/admin/users/nope/role', { role: 'admin' }, ctx.admin.token), 400, 'VALIDATION_ERROR');
    });

    test('GET /api/admin/stats reflects persisted counts', async () => {
      const res = await get('/api/admin/stats', ctx.admin.token);
      assert.equal(res.status, 200, res.text);
      const s = res.body;
      assert.equal(s.users, await User.countDocuments());
      assert.equal(s.categories, await Category.countDocuments());
      assert.equal(s.questions, await Question.countDocuments());
      assert.equal(s.matches.finished, await Match.countDocuments({ status: 'finished' }));
      assert.ok(s.matches.finished >= 2);
      assert.ok(s.matches.active >= 1, 'the inserted active match is counted');
      assert.ok(Number.isInteger(s.onlineUsers) && s.onlineUsers >= 0);
      assert.ok(Number.isInteger(s.queueSize) && s.queueSize >= 0);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe('badges catalog (FR-10)', () => {
    test('GET /api/badges returns the 9 contract badges with key/name/description/icon', async () => {
      const u = await registerUser();
      const res = await get('/api/badges', u.token);
      assert.equal(res.status, 200, res.text);
      assert.deepEqual(res.body.badges.map((b) => b.key), BADGE_KEYS);
      for (const b of res.body.badges) {
        assert.equal(typeof b.name, 'string');
        assert.equal(typeof b.description, 'string');
        assert.equal(typeof b.icon, 'string');
        assert.ok(b.name.length > 0 && b.description.length > 0);
      }
      assert.equal(res.body.badges.find((b) => b.key === 'first_win').name, 'First Blood');
    });
  });
});
