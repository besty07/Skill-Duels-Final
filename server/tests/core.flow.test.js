'use strict';

const { startTestServer } = require('./setup/testServer');

describe('core flow: auth → admin content → two-player match → XP/leaderboard', () => {
  let t;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t.stop();
  });

  test('health is public, everything else needs a token', async () => {
    const health = await t.api.get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.db).toBe('connected');

    const cats = await t.api.get('/api/categories');
    expect(cats.status).toBe(401);
    expect(cats.body.error.code).toBe('UNAUTHORIZED');
  });

  test('register / login / me with validation and conflicts', async () => {
    const bad = await t.api.post('/api/auth/register').send({ username: 'x', email: 'nope', password: 'short' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(bad.body.error.details).sort()).toEqual(['email', 'password', 'username']);

    const u = await t.registerUser({ username: 'Alice_1', email: 'Alice@Test.local' });
    expect(u.user.role).toBe('player');
    expect(u.user.xp).toBe(0);
    expect(u.user.rank.tier).toBe('Bronze');
    expect(u.user.email).toBe('alice@test.local');

    const dup = await t.api.post('/api/auth/register').send({ username: 'alice_1', email: 'other@test.local', password: 'Password123!' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.details.username).toBeDefined();

    const login = await t.api.post('/api/auth/login').send({ email: 'alice@test.local', password: 'Password123!' });
    expect(login.status).toBe(200);
    expect(login.body.token).toBeTruthy();

    const byUsername = await t.api.post('/api/auth/login').send({ email: 'Alice_1', password: 'Password123!' });
    expect(byUsername.status).toBe(200);

    const wrong = await t.api.post('/api/auth/login').send({ email: 'alice@test.local', password: 'Password123?' });
    expect(wrong.status).toBe(401);

    const me = await t.api.get('/api/auth/me').set(u.auth);
    expect(me.status).toBe(200);
    expect(me.body.user.id).toBe(u.id);
  });

  test('admin CRUD is role protected and questions never leak to players', async () => {
    const player = await t.registerUser();
    const admin = await t.createAdmin();

    const forbidden = await t.api.post('/api/admin/categories').set(player.auth).send({ name: 'Nope' });
    expect(forbidden.status).toBe(403);

    const created = await t.api.post('/api/admin/categories').set(admin.auth).send({ name: 'Technical', description: 'CS' });
    expect(created.status).toBe(201);
    const categoryId = created.body.category.id;
    expect(created.body.category.slug).toBe('technical');

    const dupCat = await t.api.post('/api/admin/categories').set(admin.auth).send({ name: 'technical' });
    expect(dupCat.status).toBe(409);

    const badQ = await t.api.post('/api/admin/questions').set(admin.auth).send({ categoryId, text: 'Q?', options: ['a'], correctIndex: 5 });
    expect(badQ.status).toBe(400);

    const q = await t.api.post('/api/admin/questions').set(admin.auth).send({
      categoryId, text: 'What does HTTP stand for?', options: ['Hyper Text Transfer Protocol', 'High Transfer Text Protocol'], correctIndex: 0, difficulty: 'easy',
    });
    expect(q.status).toBe(201);
    expect(q.body.question.correctIndex).toBe(0);

    const updated = await t.api.put(`/api/admin/questions/${q.body.question.id}`).set(admin.auth).send({ difficulty: 'hard' });
    expect(updated.status).toBe(200);
    expect(updated.body.question.difficulty).toBe('hard');

    const list = await t.api.get(`/api/admin/questions?categoryId=${categoryId}`).set(admin.auth);
    expect(list.body.total).toBe(1);

    const cats = await t.api.get('/api/categories').set(player.auth);
    expect(cats.status).toBe(200);
    const cat = cats.body.categories.find((c) => c.id === categoryId);
    expect(cat.questionCount).toBe(1);
    expect(JSON.stringify(cats.body)).not.toContain('correctIndex');

    const del = await t.api.delete(`/api/admin/questions/${q.body.question.id}`).set(admin.auth);
    expect(del.body.deleted).toBe(true);
  });

  test('two players get identical questions, live scores, authoritative timer, durable XP', async () => {
    const { id: categoryId, questions } = await t.seedCategory({ questions: 6 });
    const p1 = await t.registerUser();
    const p2 = await t.registerUser();
    const s1 = await t.connectSocket(p1.token);
    const s2 = await t.connectSocket(p2.token);

    const ready1 = await s1.sessionReady;
    expect(ready1.userId).toBe(p1.id);
    expect(ready1.activeMatchId).toBeNull();

    // Match states captured per player
    const q1 = await t.emitAck(s1, 'queue:join', { categoryId });
    expect(q1.ok).toBe(true);
    expect(q1.status).toBe('queued');

    const dupQueue = await t.emitAck(s1, 'queue:join', { categoryId });
    expect(dupQueue.ok).toBe(false);
    expect(dupQueue.error.code).toBe('ALREADY_QUEUED');

    const q2 = await t.emitAck(s2, 'queue:join', { categoryId });
    expect(q2.ok).toBe(true);
    expect(q2.status).toBe('matched');
    const { matchId } = q2;

    // Both see countdown with no question
    const cd1 = await t.waitForAny(s1, 'match:state', (s) => s.matchId === matchId);
    expect(cd1.matchId).toBe(matchId);
    expect(cd1.players).toHaveLength(2);

    // Cannot queue while in match
    const again = await t.emitAck(s1, 'queue:join', {});
    expect(again.ok).toBe(false);
    expect(again.error.code).toBe('ALREADY_IN_MATCH');
    expect(again.error.matchId).toBe(matchId);

    // First question
    const [st1, st2] = await Promise.all([
      t.waitForAny(s1, 'match:state', (s) => s.phase === 'question' && s.questionIndex === 0),
      t.waitForAny(s2, 'match:state', (s) => s.phase === 'question' && s.questionIndex === 0),
    ]);
    expect(st1.question.text).toBe(st2.question.text); // AC-01 same question set
    expect(st1.question.options).toEqual(st2.question.options);
    expect(st1.question).not.toHaveProperty('correctIndex');
    expect(st1).not.toHaveProperty('reveal');
    expect(st1.phaseEndsAt - st1.serverTime).toBeLessThanOrEqual(st1.question.timeLimitMs);

    // Find the correct option for Q0 from the DB fixture (text is unique)
    const fixture = questions.find((q) => q.text === st1.question.text);
    const correct = fixture.correctIndex;

    // Wrong question index rejected
    const wrongQ = await t.emitAck(s1, 'match:answer', { matchId, questionIndex: 1, optionIndex: 0 });
    expect(wrongQ.ok).toBe(false);
    expect(wrongQ.error.code).toBe('WRONG_QUESTION');

    // p1 answers correctly
    const a1 = await t.emitAck(s1, 'match:answer', { matchId, questionIndex: 0, optionIndex: correct });
    expect(a1.ok).toBe(true);
    expect(a1.accepted).toBe(true);
    expect(a1.correct).toBe(true);
    expect(a1.points).toBeGreaterThanOrEqual(100);
    expect(a1.points).toBeLessThanOrEqual(150);

    // Duplicate is idempotent
    const a1b = await t.emitAck(s1, 'match:answer', { matchId, questionIndex: 0, optionIndex: (correct + 1) % 4 });
    expect(a1b.ok).toBe(true);
    expect(a1b.accepted).toBe(false);
    expect(a1b.duplicate).toBe(true);
    expect(a1b.points).toBe(a1.points);

    // Opponent sees live score (AC-02)
    const live = await t.waitForAny(s2, 'match:score', (s) => s.players.some((p) => p.userId === p1.id && p.score > 0));
    expect(live.questionIndex).toBe(0);
    expect(live.allAnswered).toBe(false);

    // p2 does not answer: timer closes question (AC-03) → reveal shows correctIndex
    const reveal2 = await t.waitForAny(s2, 'match:state', (s) => s.phase === 'reveal' && s.questionIndex === 0, 8000);
    expect(reveal2.reveal.correctIndex).toBe(correct);
    expect(reveal2.reveal.answers[p1.id].correct).toBe(true);
    expect(reveal2.reveal.answers[p2.id]).toBeUndefined();

    const late = await t.emitAck(s2, 'match:answer', { matchId, questionIndex: 0, optionIndex: correct });
    expect(late.ok).toBe(false);
    // QUESTION_CLOSED while still in the reveal phase; WRONG_QUESTION if the next question already started.
    expect(['QUESTION_CLOSED', 'WRONG_QUESTION']).toContain(late.error.code);

    // Advance through the rest: both answer immediately each question (p2 wrong, p1 right)
    const total = st1.questionCount;
    for (let i = 1; i < total; i += 1) {
      const sq = await t.waitForAny(s1, 'match:state', (s) => s.phase === 'question' && s.questionIndex === i, 6000);
      const fx = questions.find((q) => q.text === sq.question.text);
      const r1 = await t.emitAck(s1, 'match:answer', { matchId, questionIndex: i, optionIndex: fx.correctIndex });
      expect(r1.correct).toBe(true);
      const r2 = await t.emitAck(s2, 'match:answer', { matchId, questionIndex: i, optionIndex: (fx.correctIndex + 1) % 4 });
      expect(r2.correct).toBe(false);
    }

    const finished = await t.waitForAny(s1, 'match:finished', () => true, 8000);
    expect(finished.matchId).toBe(matchId);
    expect(finished.result.winnerId).toBe(p1.id);
    expect(finished.result.endReason).toBe('completed');
    const r1 = finished.result.players.find((p) => p.userId === p1.id);
    const r2 = finished.result.players.find((p) => p.userId === p2.id);
    expect(r1.outcome).toBe('win');
    expect(r2.outcome).toBe('loss');
    expect(r1.xpEarned).toBe(50 + 10 * total + 25 + 20); // win + correct + perfect + first today
    expect(r2.xpEarned).toBe(15 + 20);
    expect(r1.newBadges.map((b) => b.key)).toEqual(expect.arrayContaining(['first_match', 'first_win', 'perfect_match']));

    const final1 = await t.waitForAny(s1, 'match:state', (s) => s.phase === 'finished', 3000);
    expect(final1.status).toBe('finished');

    // AC-04 profile updated
    const me1 = await t.api.get('/api/auth/me').set(p1.auth);
    expect(me1.body.user.xp).toBe(r1.xpEarned);
    expect(me1.body.user.stats.wins).toBe(1);
    expect(me1.body.user.badges.map((b) => b.key)).toContain('first_win');
    const me2 = await t.api.get('/api/auth/me').set(p2.auth);
    expect(me2.body.user.stats.losses).toBe(1);

    // AC-05 leaderboard order
    const lb = await t.api.get('/api/leaderboard/global').set(p2.auth);
    expect(lb.status).toBe(200);
    const idx1 = lb.body.entries.findIndex((e) => e.userId === p1.id);
    const idx2 = lb.body.entries.findIndex((e) => e.userId === p2.id);
    expect(idx1).toBeGreaterThanOrEqual(0);
    expect(idx1).toBeLessThan(idx2);
    expect(lb.body.me.userId).toBe(p2.id);

    const weekly = await t.api.get('/api/leaderboard/weekly').set(p1.auth);
    expect(weekly.status).toBe(200);
    expect(weekly.body.entries[0].userId).toBe(p1.id);
    expect(weekly.body.entries[0].xpEarned).toBe(r1.xpEarned);

    // History + review available after finish
    const hist = await t.api.get('/api/profile/history').set(p1.auth);
    expect(hist.body.total).toBe(1);
    expect(hist.body.matches[0].id).toBe(matchId);
    const detail = await t.api.get(`/api/matches/${matchId}`).set(p1.auth);
    expect(detail.status).toBe(200);
    expect(detail.body.match.review).toHaveLength(total);
    const outsider = await t.registerUser();
    const denied = await t.api.get(`/api/matches/${matchId}`).set(outsider.auth);
    expect(denied.status).toBe(403);

    // Reconnect recovery after finish: new socket gets finished state via match:join
    const s1b = await t.connectSocket(p1.token);
    const rejoin = await t.emitAck(s1b, 'match:join', { matchId });
    expect(rejoin.ok).toBe(true);
    expect(rejoin.state.status).toBe('finished');
    expect(rejoin.state.result.winnerId).toBe(p1.id);
  });

  test('reconnect mid-match restores state; forfeit ends the match; rooms work', async () => {
    const { id: categoryId } = await t.seedCategory({ questions: 4 });
    const host = await t.registerUser();
    const guest = await t.registerUser();
    const sh = await t.connectSocket(host.token);
    const sg = await t.connectSocket(guest.token);

    const room = await t.emitAck(sh, 'room:create', { categoryId });
    expect(room.ok).toBe(true);
    expect(room.code).toMatch(/^[A-Z0-9]{6}$/);

    const own = await t.emitAck(sh, 'room:join', { code: room.code });
    expect(own.error.code).toBe('ROOM_OWN');
    const nope = await t.emitAck(sg, 'room:join', { code: 'ZZZZZZ' });
    expect(nope.error.code).toBe('ROOM_NOT_FOUND');

    const joined = await t.emitAck(sg, 'room:join', { code: room.code.toLowerCase() });
    expect(joined.ok).toBe(true);
    const { matchId } = joined;

    await t.waitForAny(sh, 'match:state', (s) => s.phase === 'question' && s.questionIndex === 0);

    // Host drops and reconnects with a fresh socket: presence + session:ready + state
    const presenceOff = t.waitFor(sg, 'match:presence', (p) => p.userId === host.id && p.connected === false);
    sh.disconnect();
    await presenceOff;

    const sh2 = await t.connectSocket(host.token);
    const ready = await sh2.sessionReady;
    const state = await t.waitForAny(sh2, 'match:state', (s) => s.matchId === matchId);
    expect(ready.activeMatchId).toBe(matchId);
    expect(state.status).toBe('active');
    expect(['question', 'reveal']).toContain(state.phase);
    expect(state.question.text).toBeTruthy();
    const presenceOn = await t.waitForAny(sg, 'match:presence', (p) => p.userId === host.id && p.connected === true);
    expect(presenceOn.matchId).toBe(matchId);

    // Host answers the next fresh question so the match counts as played (participation gate)
    const fresh = await t.waitFor(sh2, 'match:state', (s) => s.phase === 'question', 8000);
    const answered = await t.emitAck(sh2, 'match:answer', { matchId, questionIndex: fresh.questionIndex, optionIndex: 0 });
    expect(answered.ok).toBe(true);

    // Guest forfeits
    const left = await t.emitAck(sg, 'match:leave', { matchId });
    expect(left.ok).toBe(true);
    const fin = await t.waitForAny(sh2, 'match:finished');
    expect(fin.result.endReason).toBe('forfeit');
    expect(fin.result.winnerId).toBe(host.id);

    // Second leave is harmless
    const leftAgain = await t.emitAck(sg, 'match:leave', { matchId });
    expect(leftAgain.ok).toBe(true);

    const profile = await t.api.get('/api/profile').set(host.auth);
    expect(profile.body.user.stats.wins).toBe(1);
    expect(profile.body.recentMatches[0].endReason).toBe('forfeit');
  });

  test('queue rejects categories without questions; "any" pairs across preferences', async () => {
    const admin = await t.createAdmin();
    const empty = await t.api.post('/api/admin/categories').set(admin.auth).send({ name: `Empty ${Date.now()}` });
    const a = await t.registerUser();
    const b = await t.registerUser();
    const sa = await t.connectSocket(a.token);
    const sb = await t.connectSocket(b.token);

    const res = await t.emitAck(sa, 'queue:join', { categoryId: empty.body.category.id });
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('NO_QUESTIONS');

    const { id: categoryId } = await t.seedCategory({ questions: 3 });
    const anyJoin = await t.emitAck(sa, 'queue:join', {});
    expect(anyJoin.status).toBe('queued');
    const leave = await t.emitAck(sa, 'queue:leave', {});
    expect(leave.ok).toBe(true);
    const again = await t.emitAck(sa, 'queue:join', { categoryId: null });
    expect(again.status).toBe('queued');
    const matched = await t.emitAck(sb, 'queue:join', { categoryId });
    expect(matched.status).toBe('matched');
    const state = await t.waitForAny(sb, 'match:state');
    expect(state.category.id).toBe(categoryId);
    const stats = await t.api.get('/api/admin/stats').set(admin.auth);
    expect(stats.status).toBe(200);
    expect(stats.body.matches.inMemory).toBeGreaterThanOrEqual(1);
  });
});

describe('transport & auth edge cases', () => {
  let t;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t.stop();
  });

  test('HTTP long-polling transport works alongside Express (browser default)', async () => {
    const u = await t.registerUser();
    const s = await t.connectSocket(u.token, { transports: ['polling'] });
    const ready = await s.sessionReady;
    expect(ready.userId).toBe(u.id);
    const pong = await t.emitAck(s, 'ping:time', {});
    expect(pong.ok).toBe(true);
    expect(typeof pong.serverTime).toBe('number');
    s.disconnect();
  });

  test('socket rejects missing or invalid tokens', async () => {
    await expect(t.connectSocket('')).rejects.toMatchObject({ message: 'UNAUTHORIZED' });
    await expect(t.connectSocket('garbage.token.value')).rejects.toMatchObject({ message: 'UNAUTHORIZED' });
  });

  test('unknown /api route returns the JSON envelope; malformed JSON is a 400', async () => {
    const u = await t.registerUser();
    const nf = await t.api.get('/api/nope').set(u.auth);
    expect(nf.status).toBe(404);
    expect(nf.body.error.code).toBe('NOT_FOUND');
    const bad = await t.api.post('/api/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('participation gate', () => {
  let t;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t.stop();
  });

  test('leaving during the countdown with no answers yields an abandoned match and zero XP', async () => {
    const { id: categoryId } = await t.seedCategory({ questions: 3 });
    const a = await t.registerUser();
    const b = await t.registerUser();
    const sa = await t.connectSocket(a.token);
    const sb = await t.connectSocket(b.token);
    await t.emitAck(sa, 'queue:join', { categoryId });
    const m = await t.emitAck(sb, 'queue:join', { categoryId });
    expect(m.status).toBe('matched');
    const left = await t.emitAck(sa, 'match:leave', { matchId: m.matchId });
    expect(left.ok).toBe(true);
    const fin = await t.waitForAny(sb, 'match:finished');
    expect(fin.result.endReason).toBe('abandoned');
    expect(fin.result.players.every((p) => p.xpEarned === 0)).toBe(true);
    const final = await t.waitForAny(sb, 'match:state', (s) => s.phase === 'finished');
    expect(final.status).toBe('abandoned');
    const me = await t.api.get('/api/auth/me').set(b.auth);
    expect(me.body.user.xp).toBe(0);
    expect(me.body.user.stats.matchesPlayed).toBe(0);
    // Both are free to queue again immediately
    const again = await t.emitAck(sa, 'queue:join', { categoryId });
    expect(again.ok).toBe(true);
  });
});

describe('hardening', () => {
  let t;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t.stop();
  });

  test('register ignores a client-supplied role', async () => {
    const res = await t.api.post('/api/auth/register').send({ username: 'sneaky1', email: 'sneaky@test.local', password: 'Password123!', role: 'admin' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('player');
    const forbidden = await t.api.get('/api/admin/stats').set('Authorization', `Bearer ${res.body.token}`);
    expect(forbidden.status).toBe(403);
  });

  test('admin numeric fields must be real integers', async () => {
    const admin = await t.createAdmin();
    const cat = await t.api.post('/api/admin/categories').set(admin.auth).send({ name: 'Strict' });
    const base = { categoryId: cat.body.category.id, text: 'Strict question?', options: ['a', 'b'] };
    for (const correctIndex of [null, true, [], '0', 1.5]) {
      const r = await t.api.post('/api/admin/questions').set(admin.auth).send({ ...base, correctIndex });
      expect(r.status).toBe(400);
      expect(r.body.error.details.correctIndex).toBeDefined();
    }
    const bad = await t.api.post('/api/admin/questions').set(admin.auth).send({ ...base, correctIndex: 0, timeLimitMs: '15000' });
    expect(bad.status).toBe(400);
    const ok = await t.api.post('/api/admin/questions').set(admin.auth).send({ ...base, correctIndex: 1, timeLimitMs: 15000 });
    expect(ok.status).toBe(201);
    const self = await t.api.patch(`/api/admin/users/${admin.id}/role`).set(admin.auth).send({ role: 'player' });
    expect(self.status).toBe(403);
  });

  test('concurrent queue:join from two tabs cannot put one user into two matches', async () => {
    const { id: categoryId } = await t.seedCategory({ questions: 3 });
    const a = await t.registerUser();
    const b = await t.registerUser();
    const c = await t.registerUser();
    const sb = await t.connectSocket(b.token);
    const sc = await t.connectSocket(c.token);
    const sa1 = await t.connectSocket(a.token);
    const sa2 = await t.connectSocket(a.token);

    // Two opponents waiting (different categories so they don't pair with each other)
    const { id: otherCategory } = await t.seedCategory({ questions: 3 });
    expect((await t.emitAck(sb, 'queue:join', { categoryId })).status).toBe('queued');
    expect((await t.emitAck(sc, 'queue:join', { categoryId: otherCategory })).status).toBe('queued');

    // A fires from both tabs at once, one per category → without the lock both would match
    const [r1, r2] = await Promise.all([
      t.emitAck(sa1, 'queue:join', { categoryId }),
      t.emitAck(sa2, 'queue:join', { categoryId: otherCategory }),
    ]);
    const results = [r1, r2];
    const matched = results.filter((r) => r.ok && r.status === 'matched');
    const rejected = results.filter((r) => !r.ok);
    expect(matched).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(['ALREADY_QUEUED', 'ALREADY_IN_MATCH']).toContain(rejected[0].error.code);

    const { Match } = require('../src/models');
    const count = await Match.countDocuments({ playerIds: a.id });
    expect(count).toBe(1);
  });

  test('socket token is not accepted from the query string', async () => {
    const u = await t.registerUser();
    await expect(t.connectSocket(undefined, { query: { token: u.token }, auth: {} })).rejects.toMatchObject({ message: 'UNAUTHORIZED' });
  });
});
