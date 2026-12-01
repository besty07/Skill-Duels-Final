'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { startTestServer } = require('./setup/testServer');

// A visitor must always get the current page, may keep fingerprinted assets, and must
// never receive the page in place of a script that a newer deploy has replaced.
describe('caching of the served client', () => {
  let t;
  let dist;
  const PAGE = '<!doctype html><title>fixture page</title>';

  beforeAll(async () => {
    dist = fs.mkdtempSync(path.join(os.tmpdir(), 'skillduels-dist-'));
    fs.mkdirSync(path.join(dist, 'assets'));
    fs.writeFileSync(path.join(dist, 'index.html'), PAGE);
    fs.writeFileSync(path.join(dist, 'theme.js'), '/* theme */');
    fs.writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), '/* bundle */');
    t = await startTestServer({ configOverrides: { SERVE_CLIENT: 'true', CLIENT_DIST: dist } });
  });
  afterAll(async () => {
    await t.stop();
    fs.rmSync(dist, { recursive: true, force: true });
  });

  test.each(['/', '/index.html', '/dashboard', '/battle/abc'])('the page at %s is revalidated on every visit', async (url) => {
    const res = await t.api.get(url);
    expect(res.status).toBe(200);
    expect(res.text).toBe(PAGE);
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  test('files without a fingerprint in their name are revalidated too', async () => {
    const res = await t.api.get('/theme.js');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-cache');
  });

  test('fingerprinted assets are cached for a year', async () => {
    const res = await t.api.get('/assets/index-abc123.js');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  test.each(['/assets/index-old999.js', '/assets/index-old999.css', '/assets/'])('a missing asset (%s) is a 404, not the page', async (url) => {
    const res = await t.api.get(url);
    expect(res.status).toBe(404);
    expect(res.text).not.toContain('fixture page');
    expect(res.headers['cache-control'] || '').not.toContain('immutable');
  });

  test('the API is unaffected', async () => {
    expect((await t.api.get('/api/health')).body.status).toBe('ok');
    expect((await t.api.get('/api/nothing')).status).toBe(404);
  });
});
