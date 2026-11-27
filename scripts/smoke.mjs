#!/usr/bin/env node
/**
 * SkillDuels — end-to-end smoke test (strategy and step table in docs/TEST_PLAN.md §5)
 *
 * Drives a RUNNING SkillDuels server through the public contract (docs/CONTRACT.md) exactly like
 * two browsers would — plain HTTP (global fetch) + socket.io-client. Nothing is mocked or stubbed.
 *
 *   SMOKE_API_URL=http://localhost:4000 node scripts/smoke.mjs
 *
 * Flow (step ids match the output and docs/TEST_PLAN.md §5):
 *   00 socket.io-client resolvable          01 GET /api/health (+ db connected)
 *   02 register A and B (unique names)       02b duplicate register → 409
 *   03 login A and B                         03b wrong password → 401
 *   04 /api/auth/me without token → 401      04b XP / rank baseline for both      (FR-01, FR-02, NFR-03)
 *   05 GET /api/categories, pick a playable one                                   (FR-08)
 *   06 socket without token → connect_error UNAUTHORIZED                          (NFR-03)
 *   06b both connect; session:ready.userId equals the JWT subject
 *   07 pair A and B into ONE match (private room by default, or the public queue) (FR-03)
 *      per question: identical text/options for A and B                          (AC-01)
 *                    no correctIndex/isCorrect in question-phase payloads         (security #4)
 *                    A answers → B receives match:score with A.answeredCurrent    (AC-02, FR-05, NFR-01)
 *                    one question nobody answers → server closes it on its own    (AC-03, FR-04)
 *                    late answer during reveal → QUESTION_CLOSED; duplicate → idempotent ack
 *   08* grading of the per-question observations
 *   09 consistent match:finished for both; 09b finished match persisted (GET /api/matches/:id)
 *   10 /api/auth/me XP equals result.xpAfter, tier matches                      (AC-04, FR-02)
 *   11 /api/leaderboard/global sorted by xp desc, both present                   (AC-05, FR-06)
 *   12 /api/leaderboard/weekly credits this match's xpEarned                     (FR-07)
 *   13 optional: admin creates a category + questions, a second match uses them (AC-06, FR-09)
 *      — runs only when SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD are set, otherwise SKIP.
 *
 * Isolation: accounts are `sm_a_<suffix>` / `sm_b_<suffix>` (+ `sm_c_<suffix>` used only as a
 * non-participant for a 403 probe), fresh every run; the private-room mode guarantees A is paired
 * with B even when other players are queued. Nothing is deleted; the accounts and the match
 * document(s) remain in the database (see docs/TEST_PLAN.md §5.4).
 *
 * Exit codes: 0 all checks passed (WARN/SKIP allowed) · 1 at least one FAIL · 2 aborted early.
 */

import { createRequire } from 'node:module';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

// ----------------------------------------------------------------------------- configuration
const env = (k, d = '') => ((process.env[k] ?? '') !== '' ? process.env[k] : d);
const envNum = (k, d) => { const v = Number(env(k, String(d))); return Number.isFinite(v) ? v : d; };
const envBool = (k, d = false) => ['1', 'true', 'yes', 'on'].includes(String(env(k, d ? '1' : '0')).toLowerCase());

const apiUrl = env('SMOKE_API_URL', env('API_URL', 'http://localhost:4000')).replace(/\/+$/, '');
const CFG = {
  apiUrl,
  apiPrefix: '/' + env('SMOKE_API_PREFIX', '/api').replace(/^\/+|\/+$/g, ''),
  socketUrl: env('SMOKE_SOCKET_URL', apiUrl).replace(/\/+$/, ''),
  socketPath: env('SMOKE_SOCKET_PATH', '/socket.io'),
  matchMode: env('SMOKE_MATCH_MODE', 'room'), // room | queue
  categoryId: env('SMOKE_CATEGORY_ID'),
  categoryName: env('SMOKE_CATEGORY'),
  userPrefix: env('SMOKE_USER_PREFIX', 'sm'),
  password: env('SMOKE_PASSWORD', 'SmokeTest-Passw0rd!'),
  emailDomain: env('SMOKE_EMAIL_DOMAIN', 'example.com'),
  timeoutMs: envNum('SMOKE_TIMEOUT_MS', 15000),
  questionTimeoutMs: envNum('SMOKE_QUESTION_TIMEOUT_MS', 90000),
  matchTimeoutMs: envNum('SMOKE_MATCH_TIMEOUT_MS', 600000),
  scoreSyncTimeoutMs: envNum('SMOKE_SCORE_SYNC_TIMEOUT_MS', 5000),
  noticeableDelayMs: envNum('SMOKE_NOTICEABLE_DELAY_MS', 1000),
  timerGraceMs: envNum('SMOKE_TIMER_GRACE_MS', 5000),
  timerQuestion: env('SMOKE_TIMER_QUESTION', '0'), // index of the question BOTH players leave unanswered; 'none' disables
  answerA: envNum('SMOKE_ANSWER_A', 0),
  answerB: envNum('SMOKE_ANSWER_B', 1),
  adminEmail: env('SMOKE_ADMIN_EMAIL'),
  adminPassword: env('SMOKE_ADMIN_PASSWORD'),
  ac06Questions: envNum('SMOKE_AC06_QUESTIONS', 3),
  ac06TimeLimitMs: envNum('SMOKE_AC06_TIME_LIMIT_MS', 5000),
  checkWeekly: envBool('SMOKE_CHECK_WEEKLY', true),
  report: env('SMOKE_REPORT'),
  json: envBool('SMOKE_JSON'),
  verbose: envBool('SMOKE_VERBOSE'),
  routes: {
    health: env('SMOKE_ROUTE_HEALTH', '/health'),
    register: env('SMOKE_ROUTE_REGISTER', '/auth/register'),
    login: env('SMOKE_ROUTE_LOGIN', '/auth/login'),
    me: env('SMOKE_ROUTE_ME', '/auth/me,/profile').split(',').map((s) => s.trim()),
    categories: env('SMOKE_ROUTE_CATEGORIES', '/categories'),
    leaderboard: env('SMOKE_ROUTE_LEADERBOARD', '/leaderboard/global'),
    leaderboardWeekly: env('SMOKE_ROUTE_LEADERBOARD_WEEKLY', '/leaderboard/weekly'),
    match: env('SMOKE_ROUTE_MATCH', '/matches/:id'),
    adminCategories: env('SMOKE_ROUTE_ADMIN_CATEGORIES', '/admin/categories'),
    adminQuestions: env('SMOKE_ROUTE_ADMIN_QUESTIONS', '/admin/questions'),
  },
  events: {
    // client → server
    queueJoin: env('SMOKE_EV_QUEUE_JOIN', 'queue:join'),
    queueLeave: env('SMOKE_EV_QUEUE_LEAVE', 'queue:leave'),
    roomCreate: env('SMOKE_EV_ROOM_CREATE', 'room:create'),
    roomJoin: env('SMOKE_EV_ROOM_JOIN', 'room:join'),
    answer: env('SMOKE_EV_ANSWER', 'match:answer'),
    // server → client
    sessionReady: env('SMOKE_EV_SESSION_READY', 'session:ready'),
    queueStatus: env('SMOKE_EV_QUEUE_STATUS', 'queue:status'),
    roomStatus: env('SMOKE_EV_ROOM_STATUS', 'room:status'),
    state: env('SMOKE_EV_STATE', 'match:state'),
    score: env('SMOKE_EV_SCORE', 'match:score'),
    finished: env('SMOKE_EV_FINISHED', 'match:finished'),
    presence: env('SMOKE_EV_PRESENCE', 'match:presence'),
    error: env('SMOKE_EV_ERROR', 'error'),
  },
};

const HELP = `SkillDuels end-to-end smoke test

  SMOKE_API_URL=http://localhost:4000 node scripts/smoke.mjs

Flags
  --help              this text
  --print-contract    print the effective routes / events / thresholds as JSON and exit

Env (all optional)
  SMOKE_API_URL / API_URL        API base URL                                  (default http://localhost:4000)
  SMOKE_API_PREFIX               REST prefix                                   (default /api)
  SMOKE_SOCKET_URL / SMOKE_SOCKET_PATH   Socket.IO origin / path               (default = API URL, /socket.io)
  SMOKE_MATCH_MODE               room (private code, isolated) | queue (public matchmaking)   (default room)
  SMOKE_CATEGORY_ID              category to play; else SMOKE_CATEGORY (name/slug); else first with questions
  SMOKE_TIMER_QUESTION           index of the question nobody answers         (default 0; 'none' disables the timer check)
  SMOKE_ANSWER_A / SMOKE_ANSWER_B  option index each player picks             (default 0 / 1)
  SMOKE_TIMEOUT_MS               per request / per wait                        (default 15000)
  SMOKE_QUESTION_TIMEOUT_MS      max wait for the next question                (default 90000)
  SMOKE_MATCH_TIMEOUT_MS         max wall time for one match                   (default 600000)
  SMOKE_SCORE_SYNC_TIMEOUT_MS    how long B waits for A's match:score          (default 5000)
  SMOKE_NOTICEABLE_DELAY_MS      NFR-01 threshold (FAIL above it)              (default 1000)
  SMOKE_TIMER_GRACE_MS           slack past question.timeLimitMs               (default 5000)
  SMOKE_CHECK_WEEKLY             probe /leaderboard/weekly (FR-07)             (default 1)
  SMOKE_ADMIN_EMAIL / SMOKE_ADMIN_PASSWORD   enables the AC-06 admin phase (seed default: admin@skillduels.local / Admin123!)
  SMOKE_AC06_QUESTIONS / SMOKE_AC06_TIME_LIMIT_MS   questions created for AC-06 (default 3 / 5000)
  SMOKE_REPORT=path.json         write a machine-readable report;  SMOKE_JSON=1 prints it;  SMOKE_VERBOSE=1 logs the wire
  SMOKE_ROUTE_* / SMOKE_EV_*     override any route or event name (see --print-contract)

Exit codes: 0 all checks passed (WARN/SKIP allowed), 1 at least one FAIL, 2 aborted before completion.`;

if (process.argv.includes('--help') || process.argv.includes('-h')) { console.log(HELP); process.exit(0); }
if (process.argv.includes('--print-contract')) {
  const { adminPassword, password, ...rest } = CFG; // never print secrets
  console.log(JSON.stringify(rest, null, 2));
  process.exit(0);
}

// ----------------------------------------------------------------------------- utilities
const now = () => Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (v, n = 160) => { try { const s = typeof v === 'string' ? v : JSON.stringify(v); return s && s.length > n ? s.slice(0, n) + '…' : s; } catch { return String(v); } };
const vlog = (...a) => { if (CFG.verbose) console.log('      ·', ...a); };
const get = (obj, path) => String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function pick(obj, paths) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const p of paths) { const v = get(obj, p); if (v !== undefined && v !== null) return v; }
  return undefined;
}
const asId = (v) => (v == null ? null : typeof v === 'object' ? asId(pick(v, ['id', '_id', 'userId'])) : String(v));
const fmtRank = (r) => (r == null ? '—' : typeof r === 'object' ? `${r.tier ?? '?'}#${r.position ?? '?'}` : String(r));
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

// ----------------------------------------------------------------------------- step runner
const steps = [];
class Skip extends Error {}
class Fatal extends Error { constructor(msg, cause) { super(msg); this.cause = cause; } }
const pad = (s, n) => String(s).padEnd(n);
/** fatal: abort the run on failure (later steps meaningless) · soft: downgrade failure to WARN (heuristic / undecided) */
async function step(id, title, fn, { fatal = false, soft = false } = {}) {
  const t0 = now();
  try {
    const detail = await fn();
    steps.push({ id, title, status: 'PASS', ms: now() - t0, detail: detail ?? null });
    console.log(` ${pad('PASS', 5)} ${pad(id, 4)} ${title}${detail != null ? ` — ${short(detail, 240)}` : ''}  (${now() - t0} ms)`);
    return detail;
  } catch (err) {
    if (err instanceof Skip) {
      steps.push({ id, title, status: 'SKIP', ms: now() - t0, reason: err.message });
      console.log(` ${pad('SKIP', 5)} ${pad(id, 4)} ${title} — ${err.message}`);
      return undefined;
    }
    const status = soft ? 'WARN' : 'FAIL';
    steps.push({ id, title, status, ms: now() - t0, error: err.message });
    console.log(` ${pad(status, 5)} ${pad(id, 4)} ${title} — ${err.message}  (${now() - t0} ms)`);
    if (CFG.verbose && err.stack) console.log(err.stack.split('\n').slice(1, 4).join('\n'));
    if (fatal && !soft) throw new Fatal(`aborting: step ${id} (${title}) failed`, err);
    return undefined;
  }
}

// ----------------------------------------------------------------------------- HTTP
async function http(method, path, { token, body, timeoutMs = CFG.timeoutMs } = {}) {
  const url = /^https?:/.test(path) ? path : CFG.apiUrl + CFG.apiPrefix + path;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const t0 = now();
  try {
    const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctrl.signal });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    vlog(`${method} ${url} → ${res.status} (${now() - t0} ms) ${short(data, 200)}`);
    return { status: res.status, ok: res.ok, data, ms: now() - t0 };
  } catch (err) {
    throw new Error(`${method} ${url}: ${err.name === 'AbortError' ? `timed out after ${timeoutMs} ms` : (err.cause?.code || err.message)}`);
  } finally { clearTimeout(timer); }
}
const errMsg = (r) => short(pick(r.data, ['error.code']) ? `${r.data.error.code}: ${r.data.error.message}` : (pick(r.data, ['error', 'message']) ?? r.data), 160);
const userOf = (d) => pick(d, ['user']) ?? (d && typeof d === 'object' && (d.username || d.id) ? d : null);

// ----------------------------------------------------------------------------- socket.io-client loader
async function loadSocketIo() {
  for (const dir of [HERE, ROOT, join(ROOT, 'server'), join(ROOT, 'client')]) {
    try {
      const entry = createRequire(join(dir, 'package.json')).resolve('socket.io-client');
      const mod = await import(pathToFileURL(entry).href);
      const io = mod.io ?? mod.default?.io ?? (typeof mod.default === 'function' ? mod.default : null);
      if (io) return { io, from: entry };
    } catch { /* next */ }
  }
  try { const mod = await import('socket.io-client'); const io = mod.io ?? mod.default?.io; if (io) return { io, from: 'bare import' }; } catch { /* fallthrough */ }
  throw new Error('socket.io-client not found — run `npm install` in the repo root (server lists it as a devDependency) or `npm i --no-save socket.io-client`');
}

// ----------------------------------------------------------------------------- players
const KIND = Object.fromEntries(Object.entries(CFG.events).map(([k, v]) => [v, k]));
class Player {
  constructor(label, suffix) {
    this.label = label;
    this.username = `${CFG.userPrefix}_${label.toLowerCase()}_${suffix}`;
    this.email = `${CFG.userPrefix}.${label.toLowerCase()}.${suffix}@${CFG.emailDomain}`;
    this.password = CFG.password;
    this.token = null; this.user = null; this.id = null; this.meRoute = null;
    this.socket = null; this.events = []; this.waiters = [];
    this.xpBefore = null; this.rankBefore = null; this.xpAfter = null; this.rankAfter = null;
  }
  record(name, payload) {
    const ev = { i: this.events.length, t: now(), name, kind: KIND[name] ?? 'other', payload };
    this.events.push(ev);
    vlog(`[${this.label}] ← ${name}${ev.kind === 'other' ? ' (unknown event)' : ''} ${short(payload, 220)}`);
    for (const w of [...this.waiters]) {
      let hit = false; try { hit = w.pred(ev); } catch { hit = false; }
      if (hit) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(ev); }
    }
  }
  cursor() { return this.events.length; }
  recent(n = 6) { return this.events.slice(-n).map((e) => e.name + (e.payload?.phase ? `(${e.payload.phase}${e.payload.questionIndex != null ? ' q' + e.payload.questionIndex : ''})` : '')).join(', ') || '(none)'; }
  /** first recorded event with index >= since matching pred; waits if needed */
  waitFor(pred, { since = 0, timeoutMs = CFG.timeoutMs, desc = 'event' } = {}) {
    for (let i = since; i < this.events.length; i++) { let hit = false; try { hit = pred(this.events[i]); } catch { hit = false; } if (hit) return Promise.resolve(this.events[i]); }
    return new Promise((resolve, reject) => {
      const w = { pred, resolve: null };
      const timer = setTimeout(() => {
        const k = this.waiters.indexOf(w); if (k >= 0) this.waiters.splice(k, 1);
        reject(new Error(`${this.label}: no ${desc} within ${timeoutMs} ms (recent: ${this.recent()})`));
      }, timeoutMs);
      w.resolve = (ev) => { clearTimeout(timer); resolve(ev); };
      this.waiters.push(w);
    });
  }
}
function connectSocket(io, token, label, onAny) {
  return new Promise((resolve, reject) => {
    const s = io(CFG.socketUrl, { path: CFG.socketPath, auth: token ? { token } : {}, transports: ['websocket', 'polling'], reconnection: false, forceNew: true, timeout: CFG.timeoutMs });
    const timer = setTimeout(() => { s.close(); reject(new Error(`${label}: socket connect timed out after ${CFG.timeoutMs} ms (${CFG.socketUrl}${CFG.socketPath})`)); }, CFG.timeoutMs + 500);
    if (onAny) s.onAny((name, ...args) => onAny(name, args[0]));
    s.on('connect', () => { clearTimeout(timer); resolve(s); });
    s.on('connect_error', (err) => { clearTimeout(timer); s.close(); const e = new Error(err.message); e.connectError = true; reject(e); });
  });
}
function emitAck(socket, name, payload, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve({ acked: false }); } }, timeoutMs);
    vlog(`→ ${name} ${short(payload)}`);
    socket.emit(name, payload, (ack) => { if (!done) { done = true; clearTimeout(timer); vlog(`   ack ${short(ack)}`); resolve({ acked: true, ack }); } });
  });
}
const ackErr = (r) => (!r.acked ? 'no ack' : (r.ack && typeof r.ack === 'object' && (r.ack.ok === false || r.ack.error)) ? `${r.ack.error?.code ?? 'ERROR'}: ${r.ack.error?.message ?? short(r.ack)}` : null);
const ackCode = (r) => r.ack?.error?.code ?? null;

// ----------------------------------------------------------------------------- accounts
async function register(p) {
  const r = await http('POST', CFG.routes.register, { body: { username: p.username, email: p.email, password: p.password } });
  expect(r.status === 201 || r.status === 200, `${p.label}: register → HTTP ${r.status} ${errMsg(r)}`);
  const u = userOf(r.data);
  if (u) { p.user = u; p.id = asId(u); }
  if (typeof r.data?.token === 'string') p.token = r.data.token;
  return { status: r.status, hasToken: !!r.data?.token };
}
async function login(p) {
  const r = await http('POST', CFG.routes.login, { body: { email: p.email, password: p.password } });
  expect(r.ok, `${p.label}: login → HTTP ${r.status} ${errMsg(r)}`);
  expect(typeof r.data?.token === 'string' && r.data.token.length > 10, `${p.label}: login response has no token (keys: ${Object.keys(r.data ?? {}).join(',')})`);
  p.token = r.data.token;
  const u = userOf(r.data);
  if (u) { p.user = u; p.id = p.id ?? asId(u); }
}
async function getMe(p) {
  const tried = [];
  for (const route of p.meRoute ? [p.meRoute] : CFG.routes.me) {
    const r = await http('GET', route, { token: p.token });
    tried.push(`${route}→${r.status}`);
    if (r.ok) { const u = userOf(r.data); if (u) { p.meRoute = route; p.user = u; p.id = p.id ?? asId(u); return u; } }
  }
  throw new Error(`${p.label}: no profile route answered (${tried.join(', ')})`);
}

// ----------------------------------------------------------------------------- match helpers
const stateOf = (e) => (e.kind === 'state' ? e.payload : null);
const phaseOf = (e) => stateOf(e)?.phase ?? null;
const qIdx = (s) => (s?.question?.index ?? s?.questionIndex ?? null);
const isFinished = (e) => e.kind === 'finished' || (stateOf(e) && (stateOf(e).status === 'finished' || stateOf(e).status === 'abandoned' || stateOf(e).phase === 'finished'));
const isErr = (e) => e.kind === 'error';
const scoreOf = (payload, userId) => (Array.isArray(payload?.players) ? payload.players.find((p) => asId(p) === userId) : null);
/** fields that would reveal the answer while a question is still open (myAnswer is the player's own, legitimately revealed) */
const LEAK_RE = /^(correct|correctIndex|correctOption|correctAnswer|correctAnswers|answerIndex|isCorrect|solution|rightAnswer|explanation)$/i;
function findLeak(obj, path = '', depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;
  for (const [k, v] of Object.entries(obj)) {
    const p = path ? `${path}.${k}` : k;
    if (k === 'myAnswer' || k === 'reveal' || k === 'result') continue; // checked separately via phase
    if (LEAK_RE.test(k)) return p;
    if (v && typeof v === 'object') { const r = findLeak(v, p, depth + 1); if (r) return r; }
  }
  return null;
}

/**
 * Pair A and B (room or queue), play the match to the end, return observations for grading.
 * Throws only when the match cannot proceed; per-question findings go into the returned record.
 */
async function playMatch(A, B, categoryId, { label = 'match', timerQuestion = CFG.timerQuestion } = {}) {
  const obs = { label, mode: CFG.matchMode, matchId: null, questionCount: null, questions: [], issues: [], finished: null };
  const sinceA = A.cursor(), sinceB = B.cursor();

  // ---- pairing
  if (CFG.matchMode === 'queue') {
    const a = await emitAck(A.socket, CFG.events.queueJoin, { categoryId });
    expect(!ackErr(a), `A: ${CFG.events.queueJoin} → ${ackErr(a)}`);
    await Promise.race([A.waitFor((e) => e.kind === 'queueStatus', { since: sinceA, timeoutMs: 1500, desc: 'queue:status' }).catch(() => null), sleep(1500)]);
    const b = await emitAck(B.socket, CFG.events.queueJoin, { categoryId });
    expect(!ackErr(b), `B: ${CFG.events.queueJoin} → ${ackErr(b)}`);
    obs.pairing = { aAck: a.ack, bAck: b.ack };
  } else {
    const a = await emitAck(A.socket, CFG.events.roomCreate, { categoryId });
    expect(!ackErr(a), `A: ${CFG.events.roomCreate} → ${ackErr(a)}`);
    const code = a.ack?.code;
    expect(typeof code === 'string' && code.length > 0, `A: room ack carries no code (${short(a.ack)})`);
    const b = await emitAck(B.socket, CFG.events.roomJoin, { code });
    expect(!ackErr(b), `B: ${CFG.events.roomJoin} ${code} → ${ackErr(b)}`);
    obs.pairing = { code, matchIdFromAck: b.ack?.matchId ?? null };
  }

  // ---- first authoritative state (countdown or question) for both
  const [sA, sB] = await Promise.all([
    A.waitFor((e) => e.kind === 'state' || isErr(e), { since: sinceA, timeoutMs: CFG.timeoutMs * 2, desc: `${CFG.events.state} after pairing` }),
    B.waitFor((e) => e.kind === 'state' || isErr(e), { since: sinceB, timeoutMs: CFG.timeoutMs * 2, desc: `${CFG.events.state} after pairing` }),
  ]);
  for (const [p, e] of [[A, sA], [B, sB]]) expect(!isErr(e), `${p.label}: server error during matchmaking: ${short(e.payload)}`);
  expect(sA.payload.matchId && sA.payload.matchId === sB.payload.matchId, `players are in different matches (A ${sA.payload.matchId}, B ${sB.payload.matchId})`);
  obs.matchId = sA.payload.matchId;
  obs.questionCount = sA.payload.questionCount ?? null;
  obs.category = sA.payload.category ?? null;
  obs.pairingSkewMs = Math.abs(sA.t - sB.t);
  const roster = (sA.payload.players ?? []).map((p) => asId(p));
  expect(roster.includes(A.id) && roster.includes(B.id) && roster.length === 2, `roster ${short(roster)} is not exactly {A, B} — is another client queued on this server?`);
  if (obs.pairing.matchIdFromAck) expect(obs.pairing.matchIdFromAck === obs.matchId, `room:join ack matchId ${obs.pairing.matchIdFromAck} ≠ state matchId ${obs.matchId}`);

  // ---- question loop
  let curA = sA.i, curB = sB.i;
  const deadline = now() + CFG.matchTimeoutMs;
  const questionState = (n) => (e) => isErr(e) || isFinished(e) || (phaseOf(e) === 'question' && qIdx(stateOf(e)) === n);
  const closedState = (n) => (e) => isErr(e) || isFinished(e) || (phaseOf(e) === 'reveal' && qIdx(stateOf(e)) === n) || (phaseOf(e) === 'question' && qIdx(stateOf(e)) > n);

  for (let n = 0; ; n++) {
    expect(now() < deadline, `match did not finish within SMOKE_MATCH_TIMEOUT_MS=${CFG.matchTimeoutMs}`);
    const [eA, eB] = await Promise.all([
      A.waitFor(questionState(n), { since: curA, timeoutMs: CFG.questionTimeoutMs, desc: `question ${n + 1} state or finish` }),
      B.waitFor(questionState(n), { since: curB, timeoutMs: CFG.questionTimeoutMs, desc: `question ${n + 1} state or finish` }),
    ]);
    for (const [p, e] of [[A, eA], [B, eB]]) expect(!isErr(e), `${p.label}: server error during match: ${short(e.payload)}`);
    if (isFinished(eA) || isFinished(eB)) {
      const fA = await A.waitFor((e) => e.kind === 'finished', { since: curA, timeoutMs: CFG.timeoutMs, desc: CFG.events.finished });
      const fB = await B.waitFor((e) => e.kind === 'finished', { since: curB, timeoutMs: CFG.timeoutMs, desc: CFG.events.finished });
      const stA = await A.waitFor((e) => stateOf(e)?.status === 'finished', { since: curA, timeoutMs: CFG.timeoutMs, desc: 'final match:state' }).catch(() => null);
      obs.finished = { A: fA.payload, B: fB.payload, skewMs: Math.abs(fA.t - fB.t), finalStateA: stA?.payload ?? null, event: fA.name };
      break;
    }
    curA = eA.i + 1; curB = eB.i + 1;
    const qA = eA.payload.question, qB = eB.payload.question;
    const rec = {
      n, text: qA.text, textB: qB.text, options: qA.options?.length ?? 0,
      sameText: qA.text === qB.text, sameOptions: JSON.stringify(qA.options) === JSON.stringify(qB.options),
      arrivalSkewMs: Math.abs(eA.t - eB.t),
      leak: findLeak(eA.payload) || findLeak(eB.payload) || (eA.payload.reveal ? 'reveal (present during question phase)' : null),
      timeLimitMs: qA.timeLimitMs ?? null, phaseWindowMs: (eA.payload.phaseEndsAt && eA.payload.phaseStartedAt) ? eA.payload.phaseEndsAt - eA.payload.phaseStartedAt : null,
      timer: null, scoreSyncMs: null, scoreSyncOk: null, advanceMs: null, ackA: null, ackB: null, lateAnswer: null, duplicate: null, revealMatchesAnswers: null,
    };
    const limit = rec.timeLimitMs ?? rec.phaseWindowMs ?? 60000;
    const advTimeout = limit + CFG.timerGraceMs + 2000;
    const isTimerQ = timerQuestion !== 'none' && n === Number(timerQuestion);

    if (isTimerQ) {
      const t0 = Math.max(eA.t, eB.t);
      const [cA, cB] = await Promise.all([
        A.waitFor(closedState(n), { since: curA, timeoutMs: advTimeout, desc: 'reveal/advance driven by the countdown (nobody answered)' }),
        B.waitFor(closedState(n), { since: curB, timeoutMs: advTimeout, desc: 'reveal/advance driven by the countdown (nobody answered)' }),
      ]);
      for (const [p, e] of [[A, cA], [B, cB]]) expect(!isErr(e), `${p.label}: server error while waiting for the countdown: ${short(e.payload)}`);
      rec.timer = { elapsedMs: Math.max(cA.t, cB.t) - t0, phaseAfter: phaseOf(cA) ?? cA.name, skewMs: Math.abs(cA.t - cB.t) };
      // AC-03: an answer after the question closed must be rejected
      const late = await emitAck(A.socket, CFG.events.answer, { matchId: obs.matchId, questionIndex: n, optionIndex: 0 });
      rec.lateAnswer = { rejected: !!ackErr(late), code: ackCode(late) };
    } else {
      const ans = { matchId: obs.matchId, questionIndex: n, optionIndex: Math.min(CFG.answerA, Math.max(0, rec.options - 1)) };
      const cursorB = B.cursor(); const tSend = now();
      rec.ackA = await emitAck(A.socket, CFG.events.answer, ans);
      if (ackErr(rec.ackA)) obs.issues.push(`q${n + 1}: A's answer rejected: ${ackErr(rec.ackA)}`);
      try {
        const s = await B.waitFor((e) => (e.kind === 'score' || e.kind === 'state') && qIdx(e.payload) === n && scoreOf(e.payload, A.id)?.answeredCurrent === true, { since: cursorB, timeoutMs: CFG.scoreSyncTimeoutMs, desc: `${CFG.events.score} marking A as answered` });
        rec.scoreSyncMs = s.t - tSend; rec.scoreSyncEvent = s.name;
        const sa = scoreOf(s.payload, A.id);
        rec.scoreSyncOk = typeof rec.ackA.ack?.score === 'number' ? sa.score === rec.ackA.ack.score : true;
        rec.scoreSeenByB = sa?.score ?? null;
      } catch { rec.scoreSyncMs = null; }
      if (!rec.ackA.acked && rec.scoreSyncMs == null && obs.questions.filter((q) => q.timer == null).length === 0) {
        throw new Error(`'${CFG.events.answer}' was neither acknowledged nor followed by a ${CFG.events.score} push — event name / payload mismatch with the server? (see --print-contract, SMOKE_EV_ANSWER)`);
      }
      if (n === 1 || (timerQuestion === '1' && n === 2)) { // idempotency probe once per match (security #8)
        const dup = await emitAck(A.socket, CFG.events.answer, ans);
        rec.duplicate = { acked: dup.acked, ack: dup.ack ?? null, idempotent: !!(dup.ack && (dup.ack.duplicate === true || dup.ack.accepted === false || ackCode(dup) === 'ALREADY_ANSWERED')) };
      }
      const ansB = { matchId: obs.matchId, questionIndex: n, optionIndex: Math.min(CFG.answerB, Math.max(0, rec.options - 1)) };
      const t1 = now(); // reveal latency is measured from the moment B's (second) answer leaves
      rec.ackB = await emitAck(B.socket, CFG.events.answer, ansB);
      if (ackErr(rec.ackB)) obs.issues.push(`q${n + 1}: B's answer rejected: ${ackErr(rec.ackB)}`);
      const [cA, cB] = await Promise.all([
        A.waitFor(closedState(n), { since: curA, timeoutMs: advTimeout, desc: 'reveal after both answered' }),
        B.waitFor(closedState(n), { since: curB, timeoutMs: advTimeout, desc: 'reveal after both answered' }),
      ]);
      for (const [p, e] of [[A, cA], [B, cB]]) expect(!isErr(e), `${p.label}: server error after answering: ${short(e.payload)}`);
      rec.advanceMs = Math.max(cA.t, cB.t) - t1;
      const rv = stateOf(cA)?.reveal;
      if (rv?.answers) rec.revealMatchesAnswers = rv.answers[A.id]?.optionIndex === ans.optionIndex && rv.answers[B.id]?.optionIndex === ansB.optionIndex;
      rec.revealHasCorrectIndex = typeof rv?.correctIndex === 'number';
    }
    obs.questions.push(rec);
    console.log(`        q${n + 1}${obs.questionCount ? `/${obs.questionCount}` : ''}: ${rec.sameText && rec.sameOptions ? 'identical' : 'DIFFERENT'} for A/B` +
      (isTimerQ
        ? `, unanswered → '${rec.timer.phaseAfter}' after ${rec.timer.elapsedMs} ms (limit ${rec.timeLimitMs ?? '?'} ms), late answer ${rec.lateAnswer.rejected ? `rejected ${rec.lateAnswer.code}` : 'ACCEPTED'}`
        : `, B saw A's answer ${rec.scoreSyncMs != null ? `after ${rec.scoreSyncMs} ms` : `NOT within ${CFG.scoreSyncTimeoutMs} ms`}, reveal ${rec.advanceMs} ms after both answered`) +
      (rec.leak ? `, LEAK at ${rec.leak}` : ''));
  }
  return obs;
}

// ----------------------------------------------------------------------------- main
const report = { startedAt: new Date().toISOString(), apiUrl: CFG.apiUrl, socketUrl: CFG.socketUrl, matchMode: CFG.matchMode, players: {}, category: null, match: null, leaderboard: null, weekly: null, ac06: null, steps };
let A, B, io, exitCode = 0;
const watchdog = setTimeout(() => { console.error('global watchdog fired — exiting'); process.exit(2); }, CFG.matchTimeoutMs * 2 + 120000);
watchdog.unref();

let suffix;
async function main() {
  suffix = now().toString(36) + randomBytes(2).toString('hex');
  A = new Player('A', suffix); B = new Player('B', suffix);
  console.log(`SkillDuels smoke — API ${CFG.apiUrl}${CFG.apiPrefix} · socket ${CFG.socketUrl}${CFG.socketPath} · mode ${CFG.matchMode} · ${report.startedAt}`);
  console.log(`accounts ${A.username} / ${B.username}   (SMOKE_VERBOSE=1 for wire-level detail)\n`);

  await step('00', 'socket.io-client resolvable', async () => { const r = await loadSocketIo(); io = r.io; return r.from.replace(ROOT, '.'); }, { fatal: true });

  await step('01', `GET ${CFG.routes.health} responds`, async () => {
    const r = await http('GET', CFG.routes.health);
    expect(r.ok, `HTTP ${r.status} ${errMsg(r)}`);
    if (r.data?.db) expect(r.data.db === 'connected', `health reports db=${r.data.db}`);
    return `${r.status} ${short(r.data, 100)}`;
  }, { fatal: true });

  await step('02', 'register two fresh accounts (FR-01)', async () => {
    const a = await register(A), b = await register(B);
    return `A ${a.status}${a.hasToken ? '+token' : ''} id=${A.id} · B ${b.status}${b.hasToken ? '+token' : ''} id=${B.id}`;
  }, { fatal: true });
  await step('02b', 'duplicate registration → 409 (FR-01)', async () => {
    const r = await http('POST', CFG.routes.register, { body: { username: A.username, email: A.email, password: A.password } });
    expect(r.status === 409 || (r.status >= 400 && r.status < 500), `expected 409, got ${r.status}`);
    return `HTTP ${r.status} ${errMsg(r)}`;
  });

  await step('03', 'login both accounts (FR-01)', async () => { await login(A); await login(B); return 'tokens received for A and B'; }, { fatal: true });
  await step('03b', 'wrong password → 401 (FR-01)', async () => {
    const r = await http('POST', CFG.routes.login, { body: { email: A.email, password: A.password + 'x' } });
    expect(r.status === 401 || r.status === 400, `expected 401, got ${r.status}`);
    return `HTTP ${r.status} ${errMsg(r)}`;
  });

  await step('04', 'profile route rejects a missing token (NFR-03)', async () => {
    const r = await http('GET', CFG.routes.me[0]);
    expect(r.status === 401 || r.status === 403, `GET ${CFG.routes.me[0]} without token → ${r.status}`);
    const bad = await http('GET', CFG.routes.me[0], { token: A.token.slice(0, -4) + 'xxxx' });
    expect(bad.status === 401 || bad.status === 403, `tampered token → ${bad.status}`);
    return `missing → ${r.status}, tampered → ${bad.status}`;
  });
  await step('04b', 'XP and rank baseline on both profiles (FR-02)', async () => {
    const ua = await getMe(A), ub = await getMe(B);
    A.xpBefore = ua.xp; B.xpBefore = ub.xp; A.rankBefore = ua.rank; B.rankBefore = ub.rank;
    expect(typeof A.xpBefore === 'number' && typeof B.xpBefore === 'number', `no numeric xp on profile (keys: ${Object.keys(ua).join(',')})`);
    expect(A.id && B.id && A.id !== B.id, 'could not read distinct user ids');
    report.players = { A: { username: A.username, id: A.id, xpBefore: A.xpBefore, rankBefore: A.rankBefore ?? null }, B: { username: B.username, id: B.id, xpBefore: B.xpBefore, rankBefore: B.rankBefore ?? null } };
    return `A xp=${A.xpBefore} rank=${fmtRank(A.rankBefore)} · B xp=${B.xpBefore} rank=${fmtRank(B.rankBefore)} (via ${A.meRoute})`;
  }, { fatal: true });

  let category = null;
  await step('05', 'list categories and pick a playable one (FR-08)', async () => {
    const r = await http('GET', CFG.routes.categories, { token: A.token });
    expect(r.ok, `HTTP ${r.status} ${errMsg(r)}`);
    const list = Array.isArray(r.data) ? r.data : (r.data?.categories ?? []);
    expect(list.length > 0, 'no categories — run `npm run seed` first');
    const norm = list.map((c) => ({ id: asId(c), name: c.name ?? c.slug, slug: c.slug, count: c.questionCount ?? null }));
    category = CFG.categoryId ? norm.find((c) => c.id === CFG.categoryId)
      : CFG.categoryName ? norm.find((c) => [c.name, c.slug].some((x) => String(x).toLowerCase() === CFG.categoryName.toLowerCase()))
      : (norm.find((c) => (c.count ?? 1) > 0) ?? norm[0]);
    expect(category, `requested category not found among: ${norm.map((c) => c.name).join(', ')}`);
    expect((category.count ?? 1) > 0, `category "${category.name}" has no active questions`);
    report.category = category;
    return `${list.length} categories; playing "${category.name}" (${category.id}${category.count != null ? `, ${category.count} questions` : ''})`;
  }, { fatal: true });
  await step('05b', 'categories route rejects a missing token (NFR-03)', async () => {
    const r = await http('GET', CFG.routes.categories);
    expect(r.status === 401 || r.status === 403, `expected 401, got ${r.status}`);
    return `HTTP ${r.status}`;
  });

  await step('06', 'socket without token is rejected (NFR-03)', async () => {
    try { const s = await connectSocket(io, null, 'anon'); s.close(); throw new Error('socket connected WITHOUT a token'); }
    catch (err) { if (err.connectError) return `connect_error "${err.message}"`; throw err; }
  });
  await step('06b', 'both players connect with their JWT; session:ready identifies the token subject', async () => {
    A.socket = await connectSocket(io, A.token, 'A', (n, p) => A.record(n, p));
    B.socket = await connectSocket(io, B.token, 'B', (n, p) => B.record(n, p));
    for (const p of [A, B]) p.socket.on('disconnect', (r) => p.record('$disconnect', { reason: r }));
    const [ra, rb] = await Promise.all([A.waitFor((e) => e.kind === 'sessionReady', { desc: CFG.events.sessionReady }), B.waitFor((e) => e.kind === 'sessionReady', { desc: CFG.events.sessionReady })]);
    expect(ra.payload.userId === A.id && rb.payload.userId === B.id, `session:ready userId mismatch (A ${ra.payload.userId}, B ${rb.payload.userId})`);
    expect(!ra.payload.activeMatchId && !rb.payload.activeMatchId, 'fresh accounts report an active match');
    return `A ${A.socket.id} (${A.socket.io.engine.transport.name}) · B ${B.socket.id} · server clock offset ${ra.payload.serverTime - ra.t} ms`;
  }, { fatal: true });

  let obs = null;
  await step('07', `pair A and B via ${CFG.matchMode === 'queue' ? CFG.events.queueJoin : `${CFG.events.roomCreate} / ${CFG.events.roomJoin}`} and play the match (FR-03)`, async () => {
    obs = await playMatch(A, B, category.id, { label: 'match-1' });
    report.match = obs;
    return `matchId ${obs.matchId} · ${obs.questions.length}/${obs.questionCount ?? '?'} questions · pairing skew ${obs.pairingSkewMs} ms${obs.pairing.code ? ` · room ${obs.pairing.code}` : ''}`;
  }, { fatal: true });

  await step('08a', 'both players received the same question set (AC-01)', async () => {
    expect(obs.questions.length > 0, 'no questions observed');
    const bad = obs.questions.filter((q) => !q.sameText || !q.sameOptions);
    expect(bad.length === 0, `mismatch on question(s) ${bad.map((q) => q.n + 1).join(', ')}: ${short(bad.map((q) => [q.text, q.textB]))}`);
    expect(obs.questionCount == null || obs.questions.length === obs.questionCount, `played ${obs.questions.length} but questionCount was ${obs.questionCount}`);
    return `${obs.questions.length} identical questions, max arrival skew ${Math.max(...obs.questions.map((q) => q.arrivalSkewMs))} ms`;
  });
  await step('08b', 'open-question payloads never carry the correct answer (security #4)', async () => {
    const leaks = obs.questions.filter((q) => q.leak);
    expect(leaks.length === 0, `leaked: ${leaks.map((q) => `q${q.n + 1}:${q.leak}`).join(', ')}`);
    const revealed = obs.questions.filter((q) => q.revealHasCorrectIndex).length;
    return `${obs.questions.length} question-phase payloads clean; correctIndex appeared only in ${revealed} reveal-phase payloads`;
  });
  await step('08c', 'answers accepted and acked; reveal reflects the submitted options (NFR-04)', async () => {
    expect(obs.issues.length === 0, obs.issues.join('; '));
    const played = obs.questions.filter((q) => q.timer == null);
    const accepted = played.filter((q) => q.ackA?.ack?.accepted === true && q.ackB?.ack?.accepted === true).length;
    expect(accepted === played.length, `${played.length - accepted} question(s) without an accepted ack for both players`);
    const mismatched = played.filter((q) => q.revealMatchesAnswers === false);
    expect(mismatched.length === 0, `reveal.answers disagree with what was sent on question(s) ${mismatched.map((q) => q.n + 1).join(', ')}`);
    return `${accepted}/${played.length} questions acked {accepted:true} for both; reveal.answers matched on ${played.filter((q) => q.revealMatchesAnswers).length}`;
  });
  await step('08d', "opponent receives A's score update live (AC-02 / FR-05 / NFR-01)", async () => {
    const played = obs.questions.filter((q) => q.timer == null);
    expect(played.length > 0, 'no answered questions to evaluate');
    const missing = played.filter((q) => q.scoreSyncMs == null);
    expect(missing.length === 0, `B got no ${CFG.events.score} marking A as answered within ${CFG.scoreSyncTimeoutMs} ms on question(s) ${missing.map((q) => q.n + 1).join(', ')}`);
    const max = Math.max(...played.map((q) => q.scoreSyncMs));
    expect(max <= CFG.noticeableDelayMs, `slowest push ${max} ms exceeds SMOKE_NOTICEABLE_DELAY_MS=${CFG.noticeableDelayMs}`);
    const inconsistent = played.filter((q) => q.scoreSyncOk === false);
    expect(inconsistent.length === 0, `score seen by B differs from A's ack on question(s) ${inconsistent.map((q) => q.n + 1).join(', ')}`);
    return `${played.length}/${played.length} pushes via '${played[0].scoreSyncEvent}', max ${max} ms, scores consistent with A's ack`;
  });
  await step('08e', 'countdown closes an unanswered question and play advances (AC-03 / FR-04)', async () => {
    if (CFG.timerQuestion === 'none') throw new Skip('SMOKE_TIMER_QUESTION=none');
    const t = obs.questions.find((q) => q.timer);
    expect(t, `timer question index ${CFG.timerQuestion} was never reached`);
    const limit = t.timeLimitMs ?? t.phaseWindowMs;
    expect(limit != null, 'question payload has no timeLimitMs / phaseEndsAt');
    expect(t.timer.elapsedMs <= limit + CFG.timerGraceMs, `closed ${t.timer.elapsedMs} ms after the question, beyond ${limit} + grace ${CFG.timerGraceMs}`);
    expect(t.timer.elapsedMs >= limit * 0.8, `closed after only ${t.timer.elapsedMs} ms although timeLimitMs was ${limit} — the server did not wait for the countdown`);
    expect(t.lateAnswer?.rejected, `an answer sent after the question closed was ACCEPTED (${short(t.lateAnswer)})`);
    return `'${t.timer.phaseAfter}' ${t.timer.elapsedMs} ms after an unanswered ${limit} ms question (A/B skew ${t.timer.skewMs} ms); late answer rejected with ${t.lateAnswer.code}`;
  });
  await step('08f', 'early close when both answered; duplicate answer is idempotent (security #8)', async () => {
    const played = obs.questions.filter((q) => q.timer == null);
    const slow = played.filter((q) => q.advanceMs > CFG.noticeableDelayMs);
    expect(slow.length === 0, `reveal arrived >${CFG.noticeableDelayMs} ms after both answered on question(s) ${slow.map((q) => q.n + 1).join(', ')}`);
    const dup = obs.questions.find((q) => q.duplicate);
    if (dup) expect(dup.duplicate.idempotent, `duplicate answer was not flagged (${short(dup.duplicate.ack)})`);
    return `max reveal latency ${Math.max(...played.map((q) => q.advanceMs))} ms${dup ? `; duplicate ack ${short(dup.duplicate.ack, 90)}` : ''}`;
  });

  await step('09', 'both players receive a consistent match:finished (FR-03)', async () => {
    expect(obs.finished, 'match did not finish');
    const ra = obs.finished.A?.result, rb = obs.finished.B?.result;
    expect(ra && rb, `result missing (A ${short(obs.finished.A, 80)}, B ${short(obs.finished.B, 80)})`);
    expect(JSON.stringify(ra) === JSON.stringify(rb), 'A and B received different results');
    const pa = ra.players?.find((p) => p.userId === A.id), pb = ra.players?.find((p) => p.userId === B.id);
    expect(pa && pb, 'result.players does not list both smoke accounts');
    expect(ra.endReason === 'completed', `endReason ${ra.endReason}`);
    for (const p of [pa, pb]) expect(p.xpAfter - p.xpBefore === p.xpEarned, `${p.username}: xpAfter-xpBefore=${p.xpAfter - p.xpBefore} ≠ xpEarned ${p.xpEarned}`);
    const expectedWinner = pa.score === pb.score ? null : (pa.score > pb.score ? A.id : B.id);
    expect((ra.winnerId ?? null) === expectedWinner && ra.draw === (expectedWinner === null), `winnerId ${ra.winnerId}/draw ${ra.draw} inconsistent with scores ${pa.score}:${pb.score}`);
    report.match.result = ra;
    return `'${obs.finished.event}' (skew ${obs.finished.skewMs} ms) · ${pa.username} ${pa.score} (${pa.outcome}, +${pa.xpEarned} xp) vs ${pb.username} ${pb.score} (${pb.outcome}, +${pb.xpEarned} xp)`;
  });
  await step('09b', 'finished match persisted and reviewable via REST (NFR-04)', async () => {
    const r = await http('GET', CFG.routes.match.replace(':id', obs.matchId), { token: A.token });
    expect(r.ok, `HTTP ${r.status} ${errMsg(r)}`);
    const m = r.data?.match ?? r.data;
    expect(m.status === 'finished', `status ${m.status}`);
    const ids = (m.players ?? []).map((p) => asId(p));
    expect(ids.includes(A.id) && ids.includes(B.id), `players ${short(ids)}`);
    expect(Array.isArray(m.review) && m.review.length === obs.questions.length, `review has ${m.review?.length} entries, expected ${obs.questions.length}`);
    const answered = m.review.filter((q) => q.answers && Object.keys(q.answers).length).length;
    const anon = await http('GET', CFG.routes.match.replace(':id', obs.matchId), { token: null });
    expect(anon.status === 401, `match route without token → ${anon.status}`);
    // a third, unrelated account must not read someone else's match (ownership check, NFR-03)
    const C = new Player('C', suffix);
    await register(C); if (!C.token) await login(C);
    const stranger = await http('GET', CFG.routes.match.replace(':id', obs.matchId), { token: C.token });
    expect(stranger.status === 403, `non-participant GET match → ${stranger.status}, expected 403`);
    report.players.C = { username: C.username, id: C.id, purpose: 'non-participant 403 probe' };
    return `status finished, ${m.review.length} reviewed questions (${answered} with answers), winnerId ${m.winnerId ?? 'draw'}; anon → 401, non-participant → 403`;
  });

  await step('10', 'profile XP and rank updated and equal to the result (AC-04 / FR-02)', async () => {
    await sleep(300);
    const ua = await getMe(A), ub = await getMe(B);
    A.xpAfter = ua.xp; B.xpAfter = ub.xp; A.rankAfter = ua.rank; B.rankAfter = ub.rank;
    Object.assign(report.players.A, { xpAfter: A.xpAfter, rankAfter: A.rankAfter ?? null });
    Object.assign(report.players.B, { xpAfter: B.xpAfter, rankAfter: B.rankAfter ?? null });
    expect(A.xpAfter > A.xpBefore && B.xpAfter > B.xpBefore, `XP did not increase for both (A ${A.xpBefore}→${A.xpAfter}, B ${B.xpBefore}→${B.xpAfter})`);
    const res = report.match.result;
    if (res) {
      for (const [p, u] of [[A, ua], [B, ub]]) {
        const rp = res.players.find((x) => x.userId === p.id);
        expect(u.xp === rp.xpAfter, `${p.label}: profile xp ${u.xp} ≠ result.xpAfter ${rp.xpAfter}`);
        if (u.rank?.tier && rp.tierAfter) expect(u.rank.tier === rp.tierAfter, `${p.label}: profile tier ${u.rank.tier} ≠ result.tierAfter ${rp.tierAfter}`);
      }
    }
    expect(ua.stats?.matchesPlayed >= 1 && ub.stats?.matchesPlayed >= 1, 'stats.matchesPlayed not incremented');
    return `A ${A.xpBefore}→${A.xpAfter} (${fmtRank(A.rankBefore)}→${fmtRank(A.rankAfter)}) · B ${B.xpBefore}→${B.xpAfter} (${fmtRank(B.rankBefore)}→${fmtRank(B.rankAfter)}) · matches ${ua.stats?.matchesPlayed}/${ub.stats?.matchesPlayed}`;
  });
  await step('10b', 'badges awarded for first match (FR-10, Should)', async () => {
    const keys = (A.user?.badges ?? []).map((b) => b.key);
    expect(keys.length > 0, 'A has no badges after a finished match');
    return `A badges: ${keys.join(', ')}`;
  }, { soft: true });

  await step('11', 'global leaderboard ordered by XP desc and lists both players (AC-05 / FR-06)', async () => {
    const r = await http('GET', `${CFG.routes.leaderboard}${CFG.routes.leaderboard.includes('?') ? '&' : '?'}limit=100`, { token: A.token });
    expect(r.ok, `HTTP ${r.status} ${errMsg(r)}`);
    const rows = r.data?.entries ?? (Array.isArray(r.data) ? r.data : null);
    expect(Array.isArray(rows) && rows.length > 0, `no entries (keys: ${Object.keys(r.data ?? {}).join(',')})`);
    const xps = rows.map((e) => e.xp);
    expect(xps.every((x) => typeof x === 'number'), 'rows lack numeric xp');
    for (let i = 1; i < xps.length; i++) expect(xps[i] <= xps[i - 1], `not sorted desc at row ${i + 1}: ${xps[i - 1]} then ${xps[i]}`);
    rows.forEach((e, i) => { if (typeof e.position === 'number') expect(e.position === i + 1 + ((r.data.page ?? 1) - 1) * (r.data.limit ?? rows.length), `position ${e.position} at row ${i + 1}`); });
    const ia = rows.findIndex((e) => e.userId === A.id), ib = rows.findIndex((e) => e.userId === B.id);
    report.leaderboard = { total: r.data?.total ?? rows.length, positionA: ia + 1, positionB: ib + 1, me: r.data?.me ?? null };
    if (ia < 0 || ib < 0) {
      expect(r.data?.total > rows.length, `smoke accounts missing from a complete leaderboard (A ${ia}, B ${ib})`);
      return `${rows.length}/${r.data.total} rows sorted desc; smoke accounts beyond the first page (me.position=${r.data?.me?.position ?? '?'})`;
    }
    expect(rows[ia].xp === A.xpAfter && rows[ib].xp === B.xpAfter, `leaderboard xp (${rows[ia].xp}/${rows[ib].xp}) ≠ profile xp (${A.xpAfter}/${B.xpAfter})`);
    if (A.xpAfter !== B.xpAfter) expect((A.xpAfter > B.xpAfter) === (ia < ib), `relative order wrong: A xp ${A.xpAfter} #${ia + 1}, B xp ${B.xpAfter} #${ib + 1}`);
    if (r.data?.me?.position) expect(r.data.me.position === ia + 1, `me.position ${r.data.me.position} ≠ row ${ia + 1}`);
    return `${rows.length} rows sorted desc; A #${ia + 1} (${xps[ia]} xp), B #${ib + 1} (${xps[ib]} xp)`;
  });
  await step('11b', 'leaderboard requires a token (NFR-03; security Q1 default)', async () => {
    const r = await http('GET', CFG.routes.leaderboard);
    expect(r.status === 401 || r.status === 403, `without token → ${r.status}`);
    return `HTTP ${r.status}`;
  }, { soft: true });
  await step('12', 'weekly leaderboard credits this match (FR-07, Should)', async () => {
    if (!CFG.checkWeekly) throw new Skip('SMOKE_CHECK_WEEKLY=0');
    const r = await http('GET', `${CFG.routes.leaderboardWeekly}?limit=100`, { token: A.token });
    expect(r.ok, `HTTP ${r.status} ${errMsg(r)}`);
    const rows = r.data?.entries ?? [];
    const ea = rows.find((e) => e.userId === A.id), eb = rows.find((e) => e.userId === B.id);
    const res = report.match.result;
    report.weekly = { weekKey: r.data?.weekKey ?? null, a: ea ?? null, b: eb ?? null, me: r.data?.me ?? null };
    if (!ea || !eb) { expect(r.data?.total > rows.length, `smoke accounts missing from the weekly board (${rows.length} rows)`); return `${rows.length}/${r.data.total} rows; accounts beyond the first page`; }
    if (res) for (const [p, e] of [[A, ea], [B, eb]]) { const rp = res.players.find((x) => x.userId === p.id); expect(e.xpEarned >= rp.xpEarned, `${p.label}: weekly xpEarned ${e.xpEarned} < match xpEarned ${rp.xpEarned}`); }
    return `${r.data.weekKey ?? 'week'}: A ${ea.xpEarned} xp (#${ea.position}), B ${eb.xpEarned} xp (#${eb.position}), me.position ${r.data?.me?.position ?? '?'}`;
  }, { soft: true });

  await step('13', 'admin adds a category + questions; a new match in it uses them (AC-06 / FR-09)', async () => {
    if (!CFG.adminEmail || !CFG.adminPassword) throw new Skip('set SMOKE_ADMIN_EMAIL and SMOKE_ADMIN_PASSWORD to run the admin phase');
    const admin = new Player('ADM', 'x'); admin.email = CFG.adminEmail; admin.password = CFG.adminPassword;
    await login(admin);
    expect(admin.user?.role === 'admin', `${CFG.adminEmail} has role "${admin.user?.role}", not admin`);
    const denied = await http('POST', CFG.routes.adminQuestions, { token: A.token, body: { categoryId: category.id, text: 'must be forbidden', options: ['a', 'b'], correctIndex: 0 } });
    expect(denied.status === 403, `player POST ${CFG.routes.adminQuestions} → ${denied.status}, expected 403 (NFR-03)`);
    const tag = now().toString(36);
    const cat = await http('POST', CFG.routes.adminCategories, { token: admin.token, body: { name: `Smoke ${tag}`, description: 'created by scripts/smoke.mjs', icon: '🧪' } });
    expect(cat.status === 201, `admin POST ${CFG.routes.adminCategories} → ${cat.status} ${errMsg(cat)}`);
    const catId = asId(cat.data?.category ?? cat.data);
    expect(catId, 'new category has no id');
    const texts = new Set();
    for (let i = 0; i < CFG.ac06Questions; i++) {
      const text = `Smoke ${tag} question ${i + 1}: which option is correct?`;
      const q = await http('POST', CFG.routes.adminQuestions, { token: admin.token, body: { categoryId: catId, text, options: ['Alpha', 'Beta', 'Gamma', 'Delta'], correctIndex: i % 4, difficulty: 'easy', timeLimitMs: CFG.ac06TimeLimitMs } });
      expect(q.status === 201, `admin POST ${CFG.routes.adminQuestions} #${i + 1} → ${q.status} ${errMsg(q)}`);
      expect(q.data?.question?.correctIndex === i % 4, 'admin view should include correctIndex');
      texts.add(text);
    }
    const visible = await http('GET', CFG.routes.categories, { token: B.token });
    const seen = (visible.data?.categories ?? []).find((c) => asId(c) === catId);
    expect(seen && seen.questionCount === CFG.ac06Questions, `players see questionCount=${seen?.questionCount} for the new category, expected ${CFG.ac06Questions}`);
    const obs2 = await playMatch(A, B, catId, { label: 'match-2 (AC-06)', timerQuestion: 'none' });
    report.ac06 = { categoryId: catId, created: CFG.ac06Questions, matchId: obs2.matchId, served: obs2.questions.map((q) => q.text), result: obs2.finished?.A?.result ?? null };
    const foreign = obs2.questions.filter((q) => !texts.has(q.text));
    expect(obs2.questions.length === CFG.ac06Questions, `match-2 served ${obs2.questions.length} questions, expected ${CFG.ac06Questions}`);
    expect(foreign.length === 0, `match-2 served ${foreign.length} question(s) not created by the admin: ${short(foreign.map((q) => q.text))}`);
    expect(obs2.issues.length === 0, obs2.issues.join('; '));
    return `category ${catId} with ${CFG.ac06Questions} new questions visible to players; match-2 ${obs2.matchId} served exactly those ${obs2.questions.length}`;
  });
}

function summarise() {
  const c = { PASS: 0, WARN: 0, FAIL: 0, SKIP: 0 };
  for (const s of steps) c[s.status]++;
  report.finishedAt = new Date().toISOString();
  report.summary = c;
  console.log(`\nSummary: ${c.PASS} passed, ${c.WARN} warn, ${c.FAIL} failed, ${c.SKIP} skipped — ${((Date.parse(report.finishedAt) - Date.parse(report.startedAt)) / 1000).toFixed(1)} s`);
  if (c.FAIL) console.log('Failed: ' + steps.filter((s) => s.status === 'FAIL').map((s) => `${s.id} ${s.title}`).join(' | '));
  if (CFG.report) { mkdirSync(dirname(resolve(CFG.report)), { recursive: true }); writeFileSync(resolve(CFG.report), JSON.stringify(report, null, 2)); console.log(`Report written to ${resolve(CFG.report)}`); }
  if (CFG.json) console.log(JSON.stringify(report, null, 2));
  return c;
}

try {
  await main();
} catch (err) {
  exitCode = 2;
  console.log(`\n${err instanceof Fatal ? err.message : 'Unexpected error: ' + (err?.stack ?? err)}`);
} finally {
  for (const p of [A, B]) { try { p?.socket?.close(); } catch { /* ignore */ } }
  const c = summarise();
  if (exitCode === 0 && c.FAIL) exitCode = 1;
  clearTimeout(watchdog);
  process.exit(exitCode);
}
