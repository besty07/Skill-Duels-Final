'use strict';

const { startTestServer } = require('./setup/testServer');
const { ensureAdmin } = require('../src/services/bootstrapService');

describe('admin bootstrap', () => {
  let t;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t.stop();
  });

  test('says why the admin could not be created, without logging the password', async () => {
    const password = 'z'.repeat(80);
    const warnings = [];
    const logger = { info: () => {}, warn: (message) => warnings.push(message) };
    const config = { admin: { email: 'boss@boot.local', password, username: 'boss' } };

    expect(await ensureAdmin(config, t.server.authService, logger)).toBeNull();
    expect(warnings.join('\n')).toContain('Password is too long (72 bytes at most)');
    expect(warnings.join('\n')).not.toContain(password);
  });
});
