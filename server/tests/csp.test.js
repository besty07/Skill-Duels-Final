'use strict';

const fs = require('fs');
const path = require('path');
const { startTestServer } = require('./setup/testServer');

describe('content security policy for the served client', () => {
  let t;
  beforeAll(async () => {
    t = await startTestServer({ configOverrides: { SERVE_CLIENT: 'true' } });
  });
  afterAll(async () => {
    await t.stop();
  });

  const directive = (header, name) => header.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) || '';

  test('allows the Fontshare stylesheet and fonts, and no inline scripts', async () => {
    const res = await t.api.get('/api/health');
    const csp = res.headers['content-security-policy'];
    expect(directive(csp, 'style-src')).toContain('https://api.fontshare.com');
    expect(directive(csp, 'font-src')).toContain('https://cdn.fontshare.com');
    expect(directive(csp, 'script-src')).toBe("script-src 'self'");
  });

  test('the page has no inline script, and the theme script loads before first paint', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../../client/index.html'), 'utf8');
    const scripts = html.match(/<script\b[^>]*>/g) || [];
    expect(scripts.length).toBeGreaterThan(0);
    for (const tag of scripts) expect(tag).toMatch(/\ssrc=/);
    const theme = html.indexOf('<script src="/theme.js"></script>');
    expect(theme).toBeGreaterThan(-1);
    expect(theme).toBeLessThan(html.indexOf('</head>'));
  });
});
