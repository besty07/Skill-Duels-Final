#!/usr/bin/env node
/**
 * SkillDuels demo recorder.
 *
 * Drives the REAL running app (Vite dev server + Express/Socket.IO + MongoDB) with
 * Playwright and records three isolated browser contexts:
 *   A  = Player A (freshly registered through the UI)
 *   B  = Player B (seeded player, logs in through the UI)
 *   C  = Admin   (seeded admin, adds a category + question through the admin panel)
 *
 * Every frame is a genuine render of the application. The only "knowledge" the script
 * has that a normal player would not is the correct answer for each question, fetched
 * through the ADMIN API (GET /api/admin/questions) so the scripted players can answer
 * deliberately (A mostly right, B mixed). The app itself receives ordinary
 * `match:answer` socket events through its own client code — nothing is mocked.
 *
 * Output (OUT_DIR, default <TOOLING_DIR>/raw/<timestamp>):
 *   A.webm B.webm C.webm       raw per-context recordings (1280x960 each)
 *   timeline.json              marks (ms since T0) used by compose.mjs to cut the film
 *   stills/*.png               screenshots taken at key moments (unedited)
 *
 * Usage:
 *   cd ~/demo-tooling   # where `npm i playwright` was run (outside the repo)
 *   BASE_URL=http://localhost:5173 API_URL=http://localhost:4000 \
 *     node /path/to/skillduels/docs/demo-assets/record-demo.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const TOOLING_DIR = process.env.TOOLING_DIR || path.join(os.homedir(), 'demo-tooling');
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  ({ chromium } = require(path.join(TOOLING_DIR, 'node_modules/playwright')));
}

// ---------- configuration ----------
const BASE_URL = (process.env.BASE_URL || 'http://localhost:5173').replace(/\/$/, '');
const API_URL = (process.env.API_URL || 'http://localhost:4000').replace(/\/$/, '');
// Optional: point CHROME at a specific Chromium binary; otherwise Playwright's own bundled browser is used.
const CHROME = process.env.CHROME && fs.existsSync(process.env.CHROME) ? process.env.CHROME : undefined;
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT_DIR = process.env.OUT_DIR || path.join(TOOLING_DIR, 'raw', STAMP);
const STILLS = path.join(OUT_DIR, 'stills');
const CATEGORY_NAME = process.env.CATEGORY || 'Technical';
const ADMIN = { email: process.env.ADMIN_EMAIL || 'admin@skillduels.local', password: process.env.ADMIN_PASSWORD || 'Admin123!' };
const PLAYER_B = { email: process.env.PLAYER_B_EMAIL || 'linus@skillduels.local', password: process.env.PLAYER_B_PASSWORD || 'Player123!', username: 'linus' };
const rand = Math.random().toString(36).slice(2, 6);
const PLAYER_A = { username: `ada_${rand}`, email: `ada_${rand}@demo.local`, password: 'Demo12345!' };
// Playwright records at CSS-pixel size (frames are never upscaled), so viewport == video size.
// 1280x960 is a 4:3 desktop window; deviceScaleFactor 2 only smooths text (supersampling).
const VIEWPORT = { width: 1280, height: 960 };
const VIDEO = { width: 1280, height: 960 };
const TYPE_DELAY = 45; // ms per character, human-ish

fs.mkdirSync(STILLS, { recursive: true });

// ---------- timeline ----------
const timeline = { T0: null, baseUrl: BASE_URL, apiUrl: API_URL, players: { A: PLAYER_A.username, B: PLAYER_B.username, admin: 'admin' }, pages: {}, marks: [], notes: [] };
const now = () => Date.now();
function mark(label, extra = {}) {
  const t = now() - timeline.T0;
  timeline.marks.push({ t, label, ...extra });
  console.log(`[${(t / 1000).toFixed(1).padStart(6)}s] ${label}`, Object.keys(extra).length ? JSON.stringify(extra) : '');
  return t;
}
function note(msg) { timeline.notes.push(msg); console.log('NOTE:', msg); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function saveTimeline() { fs.writeFileSync(path.join(OUT_DIR, 'timeline.json'), JSON.stringify(timeline, null, 2)); }

async function still(page, name) {
  try { await page.screenshot({ path: path.join(STILLS, `${name}.png`) }); } catch (e) { note(`still ${name} failed: ${e.message}`); }
}

// ---------- small helpers ----------
const tid = (id) => `[data-testid="${id}"]`;

let focusStolenCount = 0;
async function typeInto(page, selector, text) {
  const el = page.locator(selector).first();
  await el.waitFor({ state: 'visible', timeout: 15000 });
  await el.click();
  await el.fill('');
  await el.type(text, { delay: TYPE_DELAY });
  // Verify the keystrokes actually landed. If a re-render stole focus mid-typing (see coordination/demo.md I2),
  // fall back to a single-shot fill so the flow can continue, and record that this happened.
  const got = await el.inputValue().catch(() => null);
  if (got !== null && got !== text) {
    focusStolenCount += 1;
    if (focusStolenCount === 1) note(`typed text did not land in ${selector} (got ${JSON.stringify(got)}); focus is being stolen mid-typing — falling back to fill() for this field`);
    await el.fill(text);
  }
}

async function clickFirst(page, candidates, { timeout = 10000 } = {}) {
  // candidates: array of locators; click the first that becomes visible.
  const deadline = now() + timeout;
  while (now() < deadline) {
    for (const loc of candidates) {
      try {
        if (await loc.first().isVisible()) { await loc.first().click(); return loc; }
      } catch { /* keep looking */ }
    }
    await sleep(150);
  }
  throw new Error('none of the candidate controls became visible');
}

async function api(method, p, { token, body } = {}) {
  const res = await fetch(API_URL + p, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${p} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

// ---------- answer key (admin API; documented in docs/DEMO.md) ----------
async function loadAnswerKey() {
  try {
    const { token } = await api('POST', '/api/auth/login', { body: { email: ADMIN.email, password: ADMIN.password } });
    const key = new Map();
    let page = 1;
    for (;;) {
      const data = await api('GET', `/api/admin/questions?limit=100&page=${page}`, { token });
      for (const q of data.questions || []) key.set(normalise(q.text), q.correctIndex);
      if (!data.total || page * (data.limit || 100) >= data.total) break;
      page += 1;
    }
    note(`answer key loaded for ${key.size} questions via admin API`);
    return { key, token };
  } catch (e) {
    note(`answer key unavailable (${e.message}); players will answer the first option`);
    return { key: new Map(), token: null };
  }
}
// The battle heading may carry a visually-hidden "Question N of M:" prefix; strip it before matching.
const normalise = (s) => String(s || '').replace(/\s+/g, ' ').replace(/^\s*question \d+ of \d+\s*[:.\-–—]?\s*/i, '').trim().toLowerCase();
function lookupKey(key, text) {
  const n = normalise(text);
  if (key.has(n)) return key.get(n);
  for (const [k, v] of key) if (n.includes(k) || k.includes(n)) return v; // tolerate extra prefix/suffix text
  return undefined;
}

// ---------- auth flows through the UI ----------
async function registerViaUi(page, u) {
  await page.goto(`${BASE_URL}/register`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(tid('input-username'), { timeout: 20000 });
  await sleep(900);
  await typeInto(page, tid('input-username'), u.username);
  await typeInto(page, tid('input-email'), u.email);
  await typeInto(page, tid('input-password'), u.password);
  // Confirm-password field (data-testid="input-confirm-password" in client/src/pages/auth/Register.tsx).
  for (const sel of [tid('input-confirm-password'), tid('input-password-confirm')]) {
    if (await page.locator(sel).count()) { await typeInto(page, sel, u.password); break; }
  }
  await sleep(400);
  await page.locator(tid('button-submit')).click();
  await page.waitForURL((url) => !/\/register/.test(url.pathname), { timeout: 20000 });
  await page.waitForLoadState('networkidle').catch(() => {});
}

async function loginViaUi(page, u) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(tid('input-email'), { timeout: 20000 });
  await sleep(700);
  await typeInto(page, tid('input-email'), u.email);
  await typeInto(page, tid('input-password'), u.password);
  await sleep(300);
  await page.locator(tid('button-submit')).click();
  await page.waitForURL((url) => !/\/login/.test(url.pathname), { timeout: 20000 });
  await page.waitForLoadState('networkidle').catch(() => {});
}

// ---------- lobby ----------
async function nav(page, testId, fallbackPath, fallbackRole) {
  // Click the sidebar link a user would click (data-testid="nav-*"); fall back to role lookup, then the route.
  const candidates = [page.locator(tid(testId)), ...(fallbackRole ? [page.getByRole('link', { name: fallbackRole })] : [])];
  try { await clickFirst(page, candidates, { timeout: 4000 }); }
  catch { await page.goto(`${BASE_URL}${fallbackPath}`, { waitUntil: 'domcontentloaded' }); }
  await page.waitForLoadState('networkidle').catch(() => {});
}

async function goToLobby(page) {
  await nav(page, 'nav-duel', '/play', /^duel$/i);
  await page.waitForSelector(tid('button-find-match'), { timeout: 20000 });
}

async function chooseCategory(page, name) {
  // Category may be a <select>, radio group, or cards/buttons.
  const select = page.locator('select').filter({ has: page.locator('option', { hasText: name }) });
  if (await select.count()) { await select.first().selectOption({ label: name }); return 'select'; }
  const byRole = [
    page.getByRole('radio', { name: new RegExp(name, 'i') }),
    page.getByRole('button', { name: new RegExp(`^${name}`, 'i') }),
    page.getByRole('option', { name: new RegExp(name, 'i') }),
    page.getByLabel(new RegExp(`^${name}`, 'i')),
    page.getByText(new RegExp(`^${name}$`, 'i')),
  ];
  await clickFirst(page, byRole, { timeout: 6000 });
  return 'click';
}

async function findMatch(page) {
  await page.locator(tid('button-find-match')).first().click();
}

// ---------- battle ----------
async function readQuestion(page) {
  // Returns { text, options[] } for the current question, or null.
  return page.evaluate(() => {
    const opts = Array.from(document.querySelectorAll('[data-testid^="option-"]'));
    if (!opts.length) return null;
    // Question text: nearest heading inside the battle area, else the largest heading on page.
    const headings = Array.from(document.querySelectorAll('h1,h2,h3'));
    const qEl = document.querySelector('[data-testid="text-question"]') || document.querySelector('[data-testid="question-text"]') || headings.find((h) => /\?|_{2,}|:\s*$/.test(h.textContent || '')) || headings[headings.length - 1];
    return { text: (qEl?.textContent || '').trim(), options: opts.map((o) => (o.textContent || '').trim()), disabled: opts.map((o) => o.disabled || o.getAttribute('aria-disabled') === 'true') };
  });
}

async function readScores(page) {
  return page.evaluate(() => ({
    me: document.querySelector('[data-testid="score-me"]')?.textContent?.trim() ?? null,
    opp: document.querySelector('[data-testid="score-opponent"]')?.textContent?.trim() ?? null,
    timer: document.querySelector('[data-testid="timer"]')?.textContent?.trim() ?? null,
  }));
}

async function waitForNewQuestion(page, prevText, timeout = 40000) {
  const deadline = now() + timeout;
  while (now() < deadline) {
    const q = await readQuestion(page);
    if (q && q.text && normalise(q.text) !== normalise(prevText) && q.disabled.some((d) => !d)) return q;
    if (await isFinished(page)) return null;
    await sleep(200);
  }
  return null;
}

async function isFinished(page) {
  return page.evaluate(() => {
    if (document.querySelector('[data-testid="result-panel"]')) return true; // components/battle/ResultPanel.tsx
    const t = document.body.innerText || '';
    return /victory|you won|you win|defeat|you lost|draw|match (over|complete|finished)/i.test(t) && !document.querySelector('[data-testid="option-0"]:not([disabled])');
  });
}

async function answer(page, q, key, { prefer = 'correct' } = {}) {
  const correct = lookupKey(key, q.text);
  let idx;
  if (prefer === 'correct' && Number.isInteger(correct)) idx = correct;
  else if (prefer === 'wrong' && Number.isInteger(correct)) idx = (correct + 1) % q.options.length;
  else idx = 0;
  await page.locator(tid(`option-${idx}`)).first().click();
  return { idx, correct, knownKey: Number.isInteger(correct) };
}

// ---------- main ----------
(async () => {
  console.log(`Recording to ${OUT_DIR}`);
  console.log(`BASE_URL=${BASE_URL} API_URL=${API_URL}`);

  // Preflight: app must be reachable, otherwise refuse to record (no fake output).
  const health = await fetch(`${API_URL}/api/health`).then((r) => r.json()).catch((e) => ({ error: e.message }));
  console.log('health:', JSON.stringify(health));
  if (!health || health.status !== 'ok') { console.error('Backend not healthy; aborting without recording.'); process.exit(2); }
  const front = await fetch(BASE_URL).then((r) => r.status).catch(() => 0);
  if (front !== 200) { console.error(`Frontend not reachable at ${BASE_URL} (status ${front}); aborting.`); process.exit(2); }

  const { key: answerKey, token: adminToken } = await loadAnswerKey();

  const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), headless: true });
  const mk = async (name) => {
    const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, recordVideo: { dir: path.join(OUT_DIR, `vid-${name}`), size: VIDEO }, colorScheme: 'light' });
    const page = await ctx.newPage();
    if (!timeline.T0) timeline.T0 = now();
    timeline.pages[name] = { createdAt: now() - timeline.T0 };
    page.on('pageerror', (e) => note(`[${name}] pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') note(`[${name}] console.error: ${m.text().slice(0, 200)}`); });
    return { ctx, page };
  };
  const A = await mk('A');
  const B = await mk('B');
  const C = await mk('C');
  saveTimeline();

  try {
    // ---- Scene 1: Player A registers ----
    mark('A_register_start');
    await registerViaUi(A.page, PLAYER_A);
    mark('A_registered', { url: A.page.url() });
    await sleep(3000);
    await still(A.page, '01-dashboard-new-player');
    mark('A_dashboard_seen');

    // ---- Scene 2: Player B logs in ----
    mark('B_login_start');
    try { await loginViaUi(B.page, PLAYER_B); }
    catch (e) {
      note(`seeded Player B login failed (${e.message}); registering a fresh Player B`);
      Object.assign(PLAYER_B, { username: `linus_${rand}`, email: `linus_${rand}@demo.local`, password: 'Demo12345!' });
      timeline.players.B = PLAYER_B.username;
      await registerViaUi(B.page, PLAYER_B);
    }
    mark('B_logged_in', { url: B.page.url() });
    await sleep(2500);
    await still(B.page, '02-dashboard-player-b');

    // ---- Scene 3: A opens lobby, picks category, finds match ----
    mark('A_lobby_start');
    await goToLobby(A.page);
    await sleep(1200);
    await still(A.page, '03-lobby-categories');
    try { const how = await chooseCategory(A.page, CATEGORY_NAME); note(`A chose category via ${how}`); } catch (e) { note(`A could not pick category "${CATEGORY_NAME}": ${e.message}; using default/any`); }
    await sleep(800);
    await findMatch(A.page);
    mark('A_queued');
    await sleep(2500);
    await still(A.page, '04-waiting-for-opponent');

    // ---- Scene 4: B does the same; match starts ----
    mark('B_lobby_start');
    await goToLobby(B.page);
    await sleep(800);
    try { await chooseCategory(B.page, CATEGORY_NAME); } catch (e) { note(`B could not pick category: ${e.message}`); }
    await sleep(500);
    await findMatch(B.page);
    mark('B_queued');
    await Promise.all([
      A.page.waitForURL(/\/battle\//, { timeout: 30000 }),
      B.page.waitForURL(/\/battle\//, { timeout: 30000 }),
    ]);
    mark('match_started', { matchUrlA: A.page.url(), matchUrlB: B.page.url() });

    // ---- Scene 5: the match ----
    let prevText = '';
    let qNo = 0;
    for (;;) {
      const q = await waitForNewQuestion(A.page, prevText, 45000);
      if (!q) break;
      qNo += 1;
      prevText = q.text;
      const same = await readQuestion(B.page);
      mark(`q${qNo}_shown`, { text: q.text.slice(0, 80), sameOnB: !!same && normalise(same.text) === normalise(q.text) });
      if (qNo === 1) await still(A.page, '05-battle-q1-A'), await still(B.page, '05-battle-q1-B');

      if (qNo === 1) {
        await sleep(2500);
        const a = await answer(A.page, q, answerKey, { prefer: 'correct' });
        mark('q1_A_answered', a);
        await sleep(2500); // let the viewer see A's score land on B's screen
        mark('q1_scores_after_A', { A: await readScores(A.page), B: await readScores(B.page) });
        await still(B.page, '06-live-score-on-B-after-A-answers');
        const b = await answer(B.page, q, answerKey, { prefer: 'wrong' });
        mark('q1_B_answered', b);
      } else if (qNo === 2) {
        await sleep(1800);
        const b = await answer(B.page, q, answerKey, { prefer: 'correct' });
        mark('q2_B_answered', b);
        await sleep(2500);
        mark('q2_scores_after_B', { A: await readScores(A.page), B: await readScores(B.page) });
        const a = await answer(A.page, q, answerKey, { prefer: 'correct' });
        mark('q2_A_answered', a);
      } else if (qNo === 3) {
        // Nobody answers: the countdown runs to zero and the question closes (AC-03).
        mark('q3_timeout_wait_start', { timer: (await readScores(A.page)).timer });
        const next = await waitForNewQuestion(A.page, q.text, 45000);
        mark('q3_timed_out_and_advanced', { timer: (await readScores(A.page)).timer });
        if (next) { prevText = ''; /* let the loop pick the new question up */ }
        continue;
      } else {
        await sleep(1200 + Math.random() * 800);
        const a = await answer(A.page, q, answerKey, { prefer: 'correct' });
        mark(`q${qNo}_A_answered`, a);
        await sleep(600 + Math.random() * 900);
        const b = await answer(B.page, q, answerKey, { prefer: qNo % 2 ? 'correct' : 'wrong' });
        mark(`q${qNo}_B_answered`, b);
      }
      await sleep(400);
      mark(`q${qNo}_scores`, { A: await readScores(A.page), B: await readScores(B.page) });
    }

    // ---- Scene 6: results ----
    const resultDeadline = now() + 30000;
    while (now() < resultDeadline && !(await isFinished(A.page))) await sleep(250);
    mark('result_shown', { finishedA: await isFinished(A.page), finishedB: await isFinished(B.page) });
    await sleep(1500);
    await still(A.page, '07-result-A');
    await still(B.page, '07-result-B');
    await sleep(4500);
    mark('result_seen');

    // ---- Scene 7: dashboard + leaderboard (Player A) ----
    mark('A_dashboard_after_start');
    await nav(A.page, 'nav-dashboard', '/dashboard', /^dashboard$/i);
    await sleep(3500);
    await still(A.page, '08-dashboard-after-match');
    mark('A_leaderboard_start');
    await nav(A.page, 'nav-leaderboard', '/leaderboard', /^leaderboard$/i);
    await A.page.waitForSelector(tid('row-leaderboard-1'), { timeout: 20000 }).catch(() => note('leaderboard row testid not found'));
    await sleep(3500);
    await still(A.page, '09-leaderboard-global');
    try {
      await clickFirst(A.page, [A.page.getByRole('tab', { name: /week/i }), A.page.getByRole('button', { name: /week/i }), A.page.getByRole('link', { name: /week/i })], { timeout: 3000 });
      mark('A_leaderboard_weekly');
      await sleep(3000);
      await still(A.page, '10-leaderboard-weekly');
    } catch { note('no weekly tab found'); }
    mark('A_leaderboard_done');

    // ---- Scene 8: admin adds a category + question ----
    mark('admin_login_start');
    await loginViaUi(C.page, { email: ADMIN.email, password: ADMIN.password });
    mark('admin_logged_in');
    await nav(C.page, 'nav-admin-overview', '/admin', /^overview$/i);
    await sleep(1500);
    await still(C.page, '11-admin-home');
    mark('admin_panel_open');

    // Add a question (the form is reached via button-add-question; fields via input-question-text / input-option-i).
    try {
      await nav(C.page, 'nav-admin-questions', '/admin/questions', /^questions$/i);
      await sleep(800);
      await C.page.locator(tid('button-add-question')).first().click();
      await C.page.waitForSelector(tid('input-question-text'), { timeout: 10000 });
      mark('admin_question_form_open');
      // Category select (data-testid="select-question-category" in pages/admin/AdminQuestions.tsx)
      const catSelect = C.page.locator(`${tid('select-question-category')}, #qf-category`).first();
      if (await catSelect.count()) { try { await catSelect.selectOption({ label: CATEGORY_NAME }); } catch (e) { note(`admin category select: ${e.message}`); } }
      await sleep(400);
      // Pick a question that does not exist yet (the server rejects duplicate text with 409), so re-runs stay truthful.
      const candidates = [
        { text: 'Which HTTP status code means "Created"?', options: ['200', '201', '301', '404'] },
        { text: 'Which HTTP method is idempotent by definition: PUT or POST?', options: ['POST', 'PUT', 'Both', 'Neither'] },
        { text: 'Which HTTP status code means "Too Many Requests"?', options: ['408', '429', '503', '401'] },
        { text: 'Which header carries a bearer token in an HTTP request?', options: ['Cookie', 'Authorization', 'X-Token', 'Accept'] },
        { text: `What port does this SkillDuels server listen on by default? (demo ${rand})`, options: ['3000', '4000', '5173', '8080'] },
      ];
      const chosen = candidates.find((c) => !answerKey.has(normalise(c.text))) || candidates[candidates.length - 1];
      note(`admin will add: ${chosen.text}`);
      await typeInto(C.page, tid('input-question-text'), chosen.text);
      const opts = chosen.options; // the correct answer is always option 2 (index 1) in the candidate list
      for (let i = 0; i < opts.length; i += 1) await typeInto(C.page, tid(`input-option-${i}`), opts[i]);
      // Mark option 2 ("201") as correct: radio #qf-correct-1 (aria-label "Option 2 is the correct answer")
      const correctCandidates = [
        C.page.locator('#qf-correct-1'),
        C.page.getByRole('radio', { name: /option 2 is the correct answer/i }),
        C.page.locator(tid('input-correct-1')),
      ];
      try { await clickFirst(C.page, correctCandidates, { timeout: 2500 }); } catch { note('could not locate "correct answer" radio; leaving default'); }
      await sleep(700);
      await clickFirst(C.page, [C.page.locator(tid('button-save-question')), C.page.getByRole('button', { name: /save|create|add question/i })], { timeout: 5000 });
      await sleep(2500);
      const dialogClosed = !(await C.page.locator(tid('input-question-text')).first().isVisible().catch(() => false));
      const inList = await C.page.locator('[data-testid^="row-question-"]').filter({ hasText: chosen.text.slice(0, 40) }).first().isVisible().catch(() => false);
      const formError = dialogClosed ? null : await C.page.locator('[role="alert"], .field-error').allInnerTexts().then((a) => a.join(' | ')).catch(() => null);
      mark('admin_question_saved', { dialogClosed, appearedInList: inList, formError });
      if (!dialogClosed) note(`ADMIN SAVE DID NOT COMPLETE: ${formError}`);
      await still(C.page, '12-admin-question-added');
    } catch (e) {
      note(`admin add-question flow failed: ${e.message}`);
      await still(C.page, '12-admin-question-FAILED');
    }
    await sleep(1500);
    mark('admin_done');
  } catch (e) {
    note(`RUN ERROR: ${e.stack || e.message}`);
    await still(A.page, 'ERROR-A'); await still(B.page, 'ERROR-B'); await still(C.page, 'ERROR-C');
  } finally {
    mark('end', { fieldsFilledInsteadOfTyped: focusStolenCount });
    saveTimeline();
    for (const [name, c] of Object.entries({ A, B, C })) {
      const vpath = await c.page.video()?.path().catch(() => null);
      await c.ctx.close();
      if (vpath && fs.existsSync(vpath)) { fs.renameSync(vpath, path.join(OUT_DIR, `${name}.webm`)); timeline.pages[name].video = `${name}.webm`; }
    }
    await browser.close();
    saveTimeline();
    console.log('done ->', OUT_DIR);
  }
})();
