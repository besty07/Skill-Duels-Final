'use strict';

const bcrypt = require('bcryptjs');
const { startTestServer } = require('./setup/testServer');
const { User } = require('../src/models');

describe('onboarding flag and password limit', () => {
  let t;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t.stop();
  });

  const bearer = (token) => ({ Authorization: `Bearer ${token}` });
  const me = (u) => t.api.get('/api/auth/me').set(u.auth);
  const register = (name, password, extra = {}) =>
    t.api.post('/api/auth/register').send({ username: name, email: `${name}@onboard.local`, password, ...extra });

  test('registration starts onboarding', async () => {
    const res = await register('fresh', 'Password123!');
    expect(res.status).toBe(201);
    expect(res.body.user.onboardingPending).toBe(true);
    const auth = bearer(res.body.token);
    expect((await t.api.get('/api/auth/me').set(auth)).body.user.onboardingPending).toBe(true);
    expect((await t.api.get('/api/profile').set(auth)).body.user.onboardingPending).toBe(true);
    expect((await t.api.get(`/api/profile/${res.body.user.id}`).set(auth)).body.user.onboardingPending).toBe(true);
    const login = await t.api.post('/api/auth/login').send({ email: 'fresh@onboard.local', password: 'Password123!' });
    expect(login.body.user.onboardingPending).toBe(true);
  });

  test('completing it persists', async () => {
    const u = await t.registerUser();
    const res = await t.api.post('/api/profile/onboarding').set(u.auth);
    expect(res.status).toBe(204);
    expect((await me(u)).body.user.onboardingPending).toBe(false);
  });

  test('completing it needs a token', async () => {
    expect((await t.api.post('/api/profile/onboarding')).status).toBe(401);
  });

  test('accounts created internally never see it', async () => {
    const { user } = await t.server.authService.createUser({ username: 'seeded', email: 'seeded@onboard.local', password: 'Password123!' });
    expect(user.onboardingPending).toBe(false);
  });

  test('hidden from others, including admins', async () => {
    const target = await t.registerUser();
    const other = await t.registerUser();
    const admin = await t.createAdmin();
    for (const viewer of [other, admin]) {
      const res = await t.api.get(`/api/profile/${target.id}`).set(viewer.auth);
      expect(res.status).toBe(200);
      expect(res.body.user).not.toHaveProperty('onboardingPending');
    }
    const list = await t.api.get('/api/admin/users').set(admin.auth);
    expect(list.body.users.length).toBeGreaterThan(0);
    for (const user of list.body.users) expect(user).not.toHaveProperty('onboardingPending');
  });

  test('clients cannot set it', async () => {
    const res = await register('sneaky', 'Password123!', { onboardingPending: false });
    expect(res.body.user.onboardingPending).toBe(true);
  });

  test('new passwords are limited to 72 bytes', async () => {
    expect((await register('exact72', 'a'.repeat(72))).status).toBe(201);
    for (const [name, password] of [['long73', 'a'.repeat(73)], ['multibyte', 'é'.repeat(37)]]) {
      const res = await register(name, password);
      expect(res.status).toBe(400);
      expect(res.body.error.details.password).toBe('Password is too long (72 bytes at most)');
    }
  });

  test('sign-in is not limited', async () => {
    const u = await t.registerUser();
    const password = 'b'.repeat(100);
    await User.updateOne({ _id: u.id }, { $set: { passwordHash: await bcrypt.hash(password, 4) } });
    const res = await t.api.post('/api/auth/login').send({ email: u.email, password });
    expect(res.status).toBe(200);
  });
});
