'use strict';

const jwt = require('jsonwebtoken');
const { startTestServer } = require('./setup/testServer');

describe('logout ends the session on the server', () => {
  let t;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t.stop();
  });

  const bearer = (token) => ({ Authorization: `Bearer ${token}` });
  const login = (u) => t.api.post('/api/auth/login').send({ email: u.email, password: u.password });

  test('logout revokes every token of that user, and only that user', async () => {
    const a = await t.registerUser();
    const other = await t.registerUser();
    const second = (await login(a)).body.token;

    const res = await t.api.post('/api/auth/logout').set(a.auth);
    expect(res.status).toBe(204);
    expect(res.text).toBe('');

    for (const token of [a.token, second]) {
      const me = await t.api.get('/api/auth/me').set(bearer(token));
      expect(me.status).toBe(401);
    }
    expect((await t.api.get('/api/auth/me').set(other.auth)).status).toBe(200);
  });

  test('a login after logout works', async () => {
    const u = await t.registerUser();
    await t.api.post('/api/auth/logout').set(u.auth);
    const again = await login(u);
    expect(again.status).toBe(200);
    expect((await t.api.get('/api/auth/me').set(bearer(again.body.token))).status).toBe(200);
  });

  test('logout disconnects open sockets and refuses the old token', async () => {
    const u = await t.registerUser();
    const socket = await t.connectSocket(u.token);
    const gone = new Promise((resolve) => socket.once('disconnect', resolve));
    await t.api.post('/api/auth/logout').set(u.auth);
    await expect(gone).resolves.toBe('io server disconnect');
    await expect(t.connectSocket(u.token)).rejects.toThrow('UNAUTHORIZED');
  });

  test('a token issued without a version is still accepted', async () => {
    const u = await t.registerUser();
    const legacy = jwt.sign({ sub: u.id, role: 'player' }, t.server.config.jwtSecret, { algorithm: 'HS256', expiresIn: '1h', issuer: 'skillduels' });
    expect((await t.api.get('/api/auth/me').set(bearer(legacy))).status).toBe(200);
  });

  test('logout without a token is 401', async () => {
    const res = await t.api.post('/api/auth/logout');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });
});
