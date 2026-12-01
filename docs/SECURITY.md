# SkillDuels — Security Design & Audit

Scope: backend (Node.js + Express + MongoDB + Socket.IO + JWT) as required by the project specification (Technical Scope §3, NFR-03, AC-01…AC-06). This document has two parts:

1. **Design checklist** — what the code must do, written before the code landed so implementers can build against it.
2. **Audit findings** — concrete issues found in the actual files, with severity, proposed fix, and whether the issue is a *prototype limitation* (acceptable for the deliverable in spec §7 "working prototype" if documented) or a *production blocker*.

Spec anchor (NFR-03, full text): *"All API endpoints must enforce authentication and role-based authorisation. Credentials, tokens, and connection strings must not be committed to source control."*

Severity scale used: **Critical** (exploitable to cheat, escalate, or exfiltrate), **High** (clear security defect, limited blast radius), **Medium** (defence-in-depth gap), **Low** (hardening / hygiene).

---

## Part 1 — Design checklist

### 1.1 Threat model (what we actually defend against)

| Actor | Goal | Primary controls |
|---|---|---|
| Cheating player | See correct answers before answering; answer after timer; answer twice; replay "match finished" to farm XP; join an opponent's match room; edit own XP/role via profile update | Answer-stripping DTO, server-authoritative timer, idempotent answer/finish, room membership checks, field whitelists |
| Anonymous attacker | Brute-force login; register spam; enumerate users; DoS via socket spam or large payloads | Rate limits, generic auth errors, body size limits, socket event throttling |
| Player posing as admin | Create/edit/delete questions or categories; set `role: 'admin'` at registration | `requireRole('admin')` on all mutations, mass-assignment whitelist, admin bootstrap only via env-driven seed |
| Developer mistake | Secret committed to git; stack traces to clients; password hash in JSON | `.env.example` + `.gitignore`, fail-fast config, `select:false` + `toJSON` transform, central error handler |

Out of scope for the prototype (documented, not fixed): email verification, password reset, MFA, device/session management, WAF, secrets manager integration, audit logging to SIEM.

### 1.2 JWT

| # | Requirement | Prototype | Production |
|---|---|---|---|
| J1 | Secret from `process.env.JWT_SECRET`; **no literal in source**. Server throws at boot if missing or shorter than 32 chars. | Required | Required |
| J2 | Algorithm pinned on verify: `jwt.verify(token, secret, { algorithms: ['HS256'] })`. Prevents `alg:none`/key-confusion. | Required | Required |
| J3 | Expiry set on sign (`expiresIn`). | `1h` acceptable | `15m` access + refresh rotation |
| J4 | Payload minimal: `{ sub: userId, role }`. No email, no password hash, no XP. | Required | Required |
| J5 | Transport: `Authorization: Bearer <token>`. If cookies are chosen instead: `httpOnly`, `SameSite=Lax`/`Strict`, `Secure`, plus CSRF token on mutations. | Header | Header or cookie+CSRF |
| J6 | `requireAuth` re-loads the user from DB (`findById(sub).select('role status')`) so a deleted/demoted user is cut off, and attaches `req.user = { id, role }`. | Recommended (cheap) | Required |
| J7 | Tokens never logged (no `console.log(req.headers)`); error messages do not echo the token. | Required | Required |
| J8 | Logout: client discards token. Document "no server-side revocation" as a limitation. | Documented | Short expiry + refresh-token denylist |
| J9 | `iss`/`aud` claims set and verified. | Optional | Recommended |

### 1.3 Passwords

| # | Requirement | Prototype | Production |
|---|---|---|---|
| P1 | `bcrypt` (or `bcryptjs`) with cost **≥ 10**; `argon2id` acceptable. Hash in a Mongoose `pre('save')` hook or in the auth service — exactly one place. | cost 10 | cost 12 |
| P2 | `passwordHash` field has `select: false` **and** a `toJSON` transform that deletes it, so it cannot leak through `res.json(user)` or socket emits. | Required | Required |
| P3 | Policy: min 8, max 72 chars (bcrypt truncates at 72 bytes), reject whitespace-only. | Required | Add breached-password check |
| P4 | Login failure returns `401 { error: 'Invalid credentials' }` for both unknown email and wrong password. Always run `bcrypt.compare` against a dummy hash when the user is not found, to keep timing uniform. | Generic message required; dummy compare recommended | Both required |
| P5 | Email/username normalised (`trim().toLowerCase()`) before lookup and before save; unique indexes on both; `E11000` mapped to `409`. | Required | Required |
| P6 | Register/login rate-limited (see §1.7). | Required | Required |
| P7 | Password change requires current password; invalidates older tokens (needs `tokenVersion` claim). | Optional | Required |

### 1.4 Admin RBAC

| # | Requirement | Prototype | Production |
|---|---|---|---|
| R1 | `role` enum `['player', 'admin']`, default `'player'`. | Required | Required |
| R2 | `POST /api/auth/register` destructures only `{ username, email, password }`. Passing `role: 'admin'` must have no effect (test for this). | Required | Required |
| R3 | `requireRole(...roles)` middleware; applied to every `POST/PUT/PATCH/DELETE` under `/api/questions`, `/api/categories`, `/api/admin`. Router-level `router.use(requireAuth, requireRole('admin'))` is preferred over per-route so new routes cannot forget it. | Required | Required |
| R4 | Admin bootstrap only by `npm run seed:admin` reading `ADMIN_EMAIL`, `ADMIN_PASSWORD` from env; script exits non-zero if either is missing; idempotent (upsert). No default like `admin@skillduels.com / admin123` in code. | Required | Required |
| R5 | Profile update (`PATCH /api/users/me`) whitelists `displayName`, `avatar` only. `xp`, `rank`, `badges`, `role`, `email` must be rejected or ignored. | Required | Required |
| R6 | Players can `GET` categories and sanitised questions (if a practice/browse view exists) but a plain `GET /api/questions` returning full documents is admin-only. | Required | Required |
| R7 | Admin actions logged with actor id (`console.info` acceptable). | Optional | Required |

### 1.5 Socket.IO authentication & authorisation

| # | Requirement | Prototype | Production |
|---|---|---|---|
| S1 | `io.use((socket, next) => …)` verifies `socket.handshake.auth.token` with the same `verifyToken()` as HTTP; on failure `next(new Error('unauthorized'))`. Query-string tokens are **not** accepted (they end up in proxy logs). | Required | Required |
| S2 | `socket.data.userId` / `socket.data.role` are the only identity source. Handlers never read `payload.userId`. | Required | Required |
| S3 | On connect, `socket.join('user:' + userId)` for targeted events. | Required | Required |
| S4 | `match:join` (or equivalent) checks `match.players.includes(userId)` before `socket.join('match:' + matchId)`. Spectating is not a Must requirement; deny. | Required | Required |
| S5 | `match:answer` validates: match exists and is `in_progress`; user is a participant; `questionIndex === match.currentIndex`; `Date.now() <= match.questionDeadline`; user has not already answered this index. Rejects via ack `{ ok:false, reason }`. | Required | Required |
| S6 | Timer is server-authoritative: the server stores `questionStartedAt`/`deadline` and advances the question itself (AC-03). Client timer is display only. | Required | Required |
| S7 | Per-socket event throttle (e.g., ≤ 20 events / 5 s; drop + warn beyond). | Recommended | Required |
| S8 | Socket.IO `cors` uses the same allow-list as Express. | Required | Required |
| S9 | Disconnect does not destroy match state immediately; a grace period lets the same `userId` reconnect and receive current state (NFR-04). The opponent is told `opponent:disconnected`. | Recommended | Required |
| S10 | Event payloads validated with the same schema library as HTTP (`matchId` string ≤ 64, `questionIndex` int ≥ 0, `answerIndex` int 0–5). | Required | Required |
| S11 | Multiple sockets per user: either disconnect the older socket or allow both but share `socket.data.userId`; never create two queue entries. | Required | Required |

### 1.6 CORS & HTTP headers

| # | Requirement | Prototype | Production |
|---|---|---|---|
| C1 | `cors({ origin: allowList, credentials: true })` where `allowList` comes from `CLIENT_ORIGIN` (comma-separated). Never `origin: '*'` together with `credentials: true`. | Required | Required |
| C2 | Methods limited to `GET,POST,PUT,PATCH,DELETE`; headers `Content-Type, Authorization`. | Recommended | Required |
| C3 | `helmet()` mounted before routes. | Required | Required + CSP tuned for the React build |
| C4 | `app.disable('x-powered-by')` (helmet does this). | Required | Required |
| C5 | `app.set('trust proxy', 1)` **only** when deployed behind a known reverse proxy; otherwise rate limiting by IP is spoofable via `X-Forwarded-For`. | Off | Set per deployment |
| C6 | HTTPS terminated at proxy; HSTS from helmet. | N/A | Required |

### 1.7 Rate limiting & abuse

| # | Requirement | Prototype | Production |
|---|---|---|---|
| L1 | `express-rate-limit`: `/api/auth/login` and `/api/auth/register` → 10 req / 15 min / IP; `429 { error: 'Too many attempts' }`. | Required | Required |
| L2 | Global API limiter → 300 req / 15 min / IP. | Recommended | Required |
| L3 | Store: in-memory. | OK | Redis store (`rate-limit-redis`) for multi-instance |
| L4 | `express.json({ limit: '50kb' })`. | Required | Required |
| L5 | Per-account login lockout / backoff after N failures. | Optional | Recommended |
| L6 | Matchmaking queue: one entry per user; `match:find` while already queued is a no-op. | Required | Required |

### 1.8 Question answer leak (the cheat that breaks the product)

| # | Requirement | Prototype | Production |
|---|---|---|---|
| A1 | `Question` schema: `correctIndex` (or `correctOptionId`/`answer`) declared `select: false`. Every read path that needs it (scoring) must `.select('+correctIndex')` explicitly. | Required | Required |
| A2 | A single `toPlayerQuestion(q)` DTO returns `{ id, text, options, timeLimitSec, categoryId }` only. All player-facing REST responses and socket emits (`match:started`, `match:question`, `match:state`, reconnect replay) go through it. | Required | Required |
| A3 | `match:started` / AC-01 "same question set": send question **ids + sanitised bodies**, never the raw `Question` documents or the `Match` document with populated questions. | Required | Required |
| A4 | Correct answer may be revealed to both players in `question:closed` **after** the question deadline / both answered — not in the answer ack to the first responder while the opponent is still answering. (Revealing in the ack would let player A tell player B out-of-band.) | Required | Required |
| A5 | `GET /api/matches/:id` for a participant returns answers only for closed questions. | Required | Required |
| A6 | Options are not re-ordered client-side with a stable "correct first" pattern; if options are shuffled, shuffle server-side and store the mapping on the match. | Recommended | Required |
| A7 | Admin `GET /api/questions` (with answers) is behind `requireRole('admin')`. | Required | Required |
| A8 | Test: a non-admin fetching any player endpoint gets a response body that does **not** contain the key `correctIndex` (grep-style assertion). | Required | Required |

### 1.9 Idempotency & race conditions

| # | Requirement | Prototype | Production |
|---|---|---|---|
| I1 | **Answer once:** persist answers as `answers: [{ userId, questionIndex, answerIndex, correct, at }]` and guard with an atomic update: `Match.updateOne({ _id, status:'in_progress', answers: { $not: { $elemMatch: { userId, questionIndex } } } }, { $push: … })`; `modifiedCount === 0` ⇒ duplicate ⇒ ack `{ ok:false, reason:'already_answered' }`. If match state is in-memory, use a `Set` keyed by `${userId}:${questionIndex}` — but then persist on each transition (NFR-04). | Required | Required (DB-backed) |
| I2 | **Finish once:** `Match.findOneAndUpdate({ _id, status:'in_progress' }, { $set: { status:'finished', … } })`; award XP/badges **only** if a document was returned. Guards against double timer firing, duplicate `match:finish` events, and two Node processes. | Required | Required |
| I3 | **XP update** uses `$inc`, never read-modify-write of `user.xp`. | Required | Required |
| I4 | **Matchmaking:** `findOneAndUpdate` on a queue document or `$addToSet` so the same user cannot be paired with themselves or appear in two matches; reject `match:find` if the user already has an `in_progress` match. | Required | Required |
| I5 | **Timer vs late answer:** the server compares `Date.now()` against the stored `deadline` (+ ≤ 500 ms tolerance for network). The `setTimeout` that advances the question must check the match is still on the same `currentIndex` before advancing (stale-timer guard). | Required | Required |
| I6 | **Register:** unique index on `email` and `username`; catch `E11000` → `409`; do not rely on a pre-check `findOne`. | Required | Required |
| I7 | **Reconnect replay:** `match:state` emitted on rejoin is a pure read; it must not re-trigger `question:started` timers. | Required | Required |
| I8 | **Weekly ranking job** (FR-07, Should): if a cron computes weekly XP, make it idempotent on `(userId, weekStart)` with an upsert. | Optional | Required |

### 1.10 Input validation

| # | Requirement | Prototype | Production |
|---|---|---|---|
| V1 | One schema library (`zod` or `joi` or `express-validator`) with a `validate(schema)` middleware returning `400 { error, details }`. | Required | Required |
| V2 | Schemas: `register` (username `^[a-zA-Z0-9_]{3,20}$`, email RFC-ish ≤ 254, password 8–72); `login`; `createCategory` (name 2–50, optional description ≤ 300); `createQuestion` (text 5–500, `options` array 2–6 of strings 1–200, `correctIndex` int in `[0, options.length)`, `categoryId` valid ObjectId, `difficulty` enum, `timeLimitSec` 5–120); `updateProfile`; `leaderboard` query (`limit` 1–100, `page` ≥ 1). | Required | Required |
| V3 | `:id` params validated with `mongoose.isValidObjectId` → `400`, not a `CastError` 500. | Required | Required |
| V4 | NoSQL injection: because schemas coerce/require primitive types, `{ "email": { "$gt": "" } }` is rejected. Add `express-mongo-sanitize` as belt-and-braces. `mongoose.set('strictQuery', true)`. | Schema required; sanitize recommended | Both |
| V5 | Socket payloads validated with the same schemas (see S10). | Required | Required |
| V6 | Central error handler: `500 { error: 'Internal error' }` in production; stack only when `NODE_ENV !== 'production'`. Mongoose `ValidationError` → `400`; `CastError` → `400`; `E11000` → `409`. | Required | Required |
| V7 | Output encoding: React escapes by default; never use `dangerouslySetInnerHTML` for question text. Server stores text as-is (no HTML stripping needed if never rendered as HTML). | Required | Required |

### 1.11 Secrets & configuration (NFR-03 second sentence)

| # | Requirement | Prototype | Production |
|---|---|---|---|
| K1 | `.env` in `.gitignore`; `.env.example` committed with placeholders (`JWT_SECRET=change-me-32-chars-minimum`, `MONGO_URI=mongodb://localhost:27017/skillduels`, `CLIENT_ORIGIN=http://localhost:5173`, `ADMIN_EMAIL=`, `ADMIN_PASSWORD=`). | Required | Required |
| K2 | Single `config.js` that reads and validates env at boot; throws on missing `JWT_SECRET`/`MONGO_URI` in production; may fall back to local Mongo in development but **never** to a default JWT secret in production. | Required | Required |
| K3 | `docker-compose.yml` (if any) passes secrets via `env_file`, not literal values. | Required | Required |
| K4 | `git log -p | grep -i "jwt_secret\|mongodb+srv"` returns nothing. | Required | Required |
| K5 | `npm audit --omit=dev` has no high/critical. | Recommended | Required |

### 1.12 Acceptance-criteria crosswalk (security relevance)

| AC | Security implication |
|---|---|
| AC-01 same question set | Both players must receive sanitised questions (A2/A3); same `questionIds` array stored on the match so a client cannot request different questions. |
| AC-02 live score to opponent | Score computed server-side from the stored answer, emitted to `match:<id>` room — never trust `score` from the client. |
| AC-03 timer closes question | Server-authoritative deadline (S6/I5). |
| AC-04 XP/rank updated | Exactly-once finish (I2/I3). |
| AC-05 leaderboard | Read-only; pagination limits (V2); no PII beyond username/avatar/xp. |
| AC-06 admin adds question | `requireRole('admin')` (R3); question validation (V2). |

---

## Part 2 — Audit findings

_Audited against the code in `/skillduels/server` as of 06 Oct 2026 ~05:40 PDT (files listed in §2.5). Line numbers refer to those files at that time; if a file has been edited since, search for the quoted code instead._

**Re-check at ~05:52 PDT** (owners had already edited `env.js`, `seed.js`, `bootstrapService.js`, `server.js`): status per finding is in the **Status** column. Re-verified by probe: `NODE_ENV=production JWT_SECRET=change-me-in-production` is now **rejected** (`>= 32 characters` rule). `server/Dockerfile` sets `NODE_ENV=production`, so the compose `app` profile now fails fast instead of running with the placeholder — correct behaviour; the compose `:?` change remains a clarity improvement.

| Status | Meaning |
|---|---|
| OPEN | Not addressed in the code at re-check |
| PARTIAL | Mitigated but the root cause remains (see note) |
| FIXED | Verified in code (and by probe where applicable) |

Method: full read of every file under `server/src`, `server/seed`, `server/tests/setup`, root `.env.example`, `server/.env.example`, `docker-compose.yml`, `.gitignore`; cross-check against `docs/CONTRACT.md`; two executable probes (reported inline as **[verified by probe]**); grep of the client for token transport and HTML injection sinks.

Classification: **PROTOTYPE-BLOCKER** = should be fixed before the prototype is handed over because it violates the spec (NFR-03) or lets a player cheat/escalate with trivial effort. **PRODUCTION** = acceptable for the prototype if documented in §2.4, must be fixed before any internet-facing deployment. **HARDENING** = defence in depth.

### 2.1 Findings table

| ID | Sev | Area | File:line | Finding (short) | Class | Status (05:52) |
|---|---|---|---|---|---|---|
| SEC-01 | **High → Medium** | Secrets / NFR-03 | `server/seed/seed.js:22-30, 144-150, 156` | Literal admin (`Admin123!`) and demo-player (`Player123!`) passwords committed. *Re-check:* seed now throws in production without `ADMIN_EMAIL`/`ADMIN_PASSWORD`, skips demo players in production, and `SEED_ON_START` is ignored in production (`env.js:58-62`). The literals remain in source as development defaults, so NFR-03's literal wording is still not met; residual risk is a dev/staging instance reachable from a network. | PROTOTYPE-BLOCKER → PRODUCTION | PARTIAL |
| SEC-02 | **High → Medium** | Admin RBAC | `server/seed/seed.js:77-84` | Seed **promotes any pre-existing account** whose email matches the seed admin email to `admin` without checking its password → pre-registration account takeover. *Re-check:* in production the email now comes from `ADMIN_EMAIL` (not public) and auto-seed on boot is disabled, which narrows the window to "operator runs `npm run seed` after an attacker guessed `ADMIN_EMAIL`"; in development the public `admin@skillduels.local` is still promotable. `upsertUser` is unchanged. | PROTOTYPE-BLOCKER → PRODUCTION | OPEN |
| SEC-03 | **High** | JWT | `server/src/config/env.js:55-58`; `docker-compose.yml:32` | Production guard only rejected the one literal `dev-secret-change-me`; `change-me-in-production` and a 1-char secret were accepted **[verified by probe]**. *Re-check:* guard now also requires `length >= 32` — re-probe with the compose default → **rejected**. `Dockerfile` sets `NODE_ENV=production`, so the compose `app` profile now fails fast. Remaining: compose should use `${JWT_SECRET:?...}` so the failure message is explicit. | PROTOTYPE-BLOCKER | FIXED (compose wording open) |
| SEC-04 | Medium | Admin RBAC / JWT | `server/src/services/bootstrapService.js:12-24` | `ADMIN_EMAIL` bootstrap promoted an existing non-admin account and reset its password; a JWT obtained before boot stayed valid as admin. *Re-check:* now refuses to promote a non-admin account (warns), only rotates the password of an existing **admin**. | PRODUCTION | FIXED |
| SEC-05 | Medium | Rate limits | `server/src/app.js:27` | `app.set('trust proxy', 1)` unconditionally. Deployed without a reverse proxy, a client sets `X-Forwarded-For` to any value per request and gets a fresh rate-limit bucket (and spoofed IPs in `morgan` logs). | PRODUCTION | OPEN |
| SEC-06 | Medium | Rate limits / passwords | `server/src/routes/auth.js:10-19`; `server/src/app.js` | One limiter of **100 req / 15 min / IP** shared by login+register; no per-account lockout; no global API limiter; no limiter on `/api/profile/:userId` or leaderboard scraping. 100 guesses/15 min against a known email is a usable online brute force. | PRODUCTION | OPEN |
| SEC-07 | Medium | Socket auth | `server/src/game/socket.js:23-25` | Handshake accepts the JWT from `socket.handshake.query.token`. Polling-transport URLs are logged by `morgan` ('combined') and by any proxy, so a client that used it would leak bearer tokens into logs. The shipped client uses `auth` only (`client/src/lib/socket.js:61`), so the path is dead code today. | PRODUCTION | OPEN |
| SEC-08 | Medium | Rate limits / socket | `server/src/game/socket.js` (all `handle(...)`) | No per-socket event throttle. `room:join` can be used to enumerate room codes (32⁶ ≈ 1.07 × 10⁹ space, so impractical today but only because of the alphabet), and `queue:join` / `room:create` each perform 2–3 DB queries per call → trivial DB-load amplification from one authenticated socket. | PRODUCTION | OPEN |
| SEC-09 | Medium | Idempotency | `server/src/game/matchmaking.js:72-106`; `server/src/game/engine.js:102-108, 166-167` | TOCTOU: a user is only recorded in `userMatch` after `Match.create()` resolves. Two near-simultaneous `queue:join` (two tabs, or one scripted client) while two other players wait both pass `assertFree()` and `createMatch()`'s `ALREADY_IN_MATCH` check → one user in two concurrent matches, double XP, and `userMatch` left pointing at only one of them. | PRODUCTION (cheat vector; low effort) | OPEN |
| SEC-10 | Medium | Secrets in logs | `server/src/index.js:20`; `server/seed/seed.js:173-176` | Boot logs the full `MONGO_URI` (which in production typically embeds `user:password@`). Seed logs demo passwords in plaintext. *Re-check:* seed now prints `(ADMIN_PASSWORD from env)` instead of the env value and no player passwords in production; `MONGO_URI` logging unchanged. | PRODUCTION | PARTIAL |
| SEC-11 | Medium | Admin RBAC (latent mass-assignment) | `server/src/services/authService.js:37, 52` | `register({ username, email, password, role = 'player' })` forwards `role` to `User.create`. The only thing preventing `POST /api/auth/register {"role":"admin"}` is the destructuring in `routes/auth.js:25`. Any future caller that passes `req.body` through is an instant privilege escalation. No test asserts the body `role` is ignored. | HARDENING (one line from PROTOTYPE-BLOCKER) | OPEN |
| SEC-12 | Medium | JWT | `server/src/services/authService.js:12-21`; `server/src/config/env.js:30` | `jwt.verify(token, secret)` without `algorithms: ['HS256']`, no `iss`/`aud`; `7d` lifetime; no revocation (`tokenVersion`), so password change / demotion does not invalidate tokens. jsonwebtoken 9.0.3 already restricts string secrets to HMAC algorithms, so `alg` confusion is not exploitable today. | PRODUCTION | OPEN |
| SEC-13 | Low | Passwords | `server/src/services/authService.js:71-74` | Unknown email returns 401 immediately; known email pays a bcrypt compare (~60–100 ms with `bcryptjs` cost 10). Timing side-channel reveals account existence. Message is already generic. | PRODUCTION | OPEN |
| SEC-14 | Medium | Answer leak (defence) | `server/src/models/Question.js:15`; `server/src/game/engine.js:48-87` | `correctIndex` is **not** `select: false` and `Question` has no `toPlayer()`; the only thing between a player and the answers is the hand-written projection in `stateFor()` and the fact that no player-facing route queries `Question` directly. Currently correct (see §2.3) but a one-line regression (`res.json({ question })`, `populate('questions.questionId')`) leaks everything. Schema also does not enforce `correctIndex < options.length`. | HARDENING | OPEN |
| SEC-15 | Low | Input validation | `server/src/routes/admin.js:61-65, 75-79` | `Number(body.correctIndex)` coerces `null`, `""`, `true`, `[]` to a valid integer **[verified by probe: `null→0`, `true→1`, `[]→0`]**. A client bug sending `correctIndex: null` silently marks option 0 correct. `timeLimitMs` accepts numeric strings. Admin-only, so impact is content integrity, not escalation. | HARDENING | OPEN |
| SEC-16 | Low | Idempotency / reliability | `server/src/game/resultService.js:22-30, 95-102` | If finalisation throws after claiming `finalizing` (e.g., `User.updateOne` fails), the match stays `finalizing` forever and every later `finalize()` loops every 250 ms with no bound. Stats are updated by `$set` of a recomputed object (read-modify-write), unlike XP which correctly uses `$inc`. | PRODUCTION | OPEN |
| SEC-17 | Low | Admin RBAC (defence) | `server/src/routes/admin.js:88-89`; `server/src/app.js:70` | Admin router has no in-router `router.use(requireAuth, requireRole('admin'))`; protection lives only at the mount line. No audit log (actor id) on role changes or content mutations. | HARDENING | OPEN |
| SEC-18 | Low | CORS | `server/src/app.js:50`; `server/src/game/socket.js:12` | `CLIENT_ORIGIN=*` makes Express reflect **any** origin with `credentials: true` (config footgun); Socket.IO treats the same `'*'` as a literal string, so the two layers disagree. Disallowed origins get `cb(null, false)` — correct (no CORS headers) — the request still executes server-side, which is fine for bearer auth. | HARDENING | OPEN |
| SEC-19 | Low | Answer leak (timing) | `server/src/game/engine.js:286, 340, 325-336` | `match:answer` ack returns `correct`/`points` immediately and `match:score` broadcasts the opponent's `correctCount` before reveal. In a true 1-v-1 the opponent cannot derive *which* option was correct; the leak only helps a player operating both accounts. Contract §3.3 specifies this behaviour. | PRODUCTION (document) | Accepted |
| SEC-20 | Info | Privacy | `server/src/models/User.js:58`; `server/src/routes/profile.js:51-60`; `server/src/services/authService.js:43-47` | `toPublic()` exposes `role` of every user to every player (admin list enumerable via profiles). Register `409` with `details.email` enumerates emails (standard trade-off). | Accepted | Accepted |
| SEC-21 | Info | Token storage (client) | `client/src/lib/storage.js`; `client/src/lib/socket.js:61` | JWT kept in `localStorage` → readable by any XSS. No `dangerouslySetInnerHTML` found; React escapes question text; CSP only active when `SERVE_CLIENT=true`. Standard SPA trade-off. | PRODUCTION (document) | Accepted |
| SEC-22 | Info | Infra | `docker-compose.yml:9-10` | Mongo published on host `27017` with no auth. Local dev only; must not be used as a server deployment template. | Accepted (documented) | Accepted |
| SEC-23 | Info | Error handling | `server/src/middleware/errorHandler.js:21` | `E11000` handler echoes `err.keyValue` (the duplicate value) to the client. Harmless for self-submitted values; remove for tidiness. | HARDENING | OPEN |
| SEC-24 | Info | Passwords | `server/src/services/authService.js:31` | Max length 128 but bcrypt only hashes the first 72 bytes; characters beyond are silently ignored. Cap at 72 or pre-hash. | HARDENING | OPEN |
| SEC-25 | Info | Scalability vs. idempotency | `server/src/game/engine.js:26-27`; `matchmaking.js:27-29`; `routes/auth.js:12` | Engine, queue, presence and rate-limit state are per-process. Running two instances breaks matchmaking and lets a user be in a match on each. The DB guards (`$not $elemMatch`, `active→finalizing`) still prevent double scoring/finalisation. | PRODUCTION (document) | Accepted |

### 2.2 Detailed findings and proposed fixes

#### SEC-01 — Committed demo credentials; seed runs in production (High, PROTOTYPE-BLOCKER)

`server/seed/seed.js:20-25`
```js
const DEMO_ADMIN = { username: 'admin', email: 'admin@skillduels.local', password: 'Admin123!' };
const DEMO_PLAYERS = [ { ..., password: 'Player123!' }, ... ];
```
and `:138` `await upsertUser(authService, DEMO_ADMIN, 'admin');` runs with no environment check. NFR-03 forbids committing credentials; a known admin login in the repository is the textbook case. `docs/DELIVERY.md §4.3` already tells the operator to "treat them as compromised", which is honest but does not satisfy the requirement.

**Fix (seed owner):**
```js
// seed/seed.js
const crypto = require('crypto');
const isProd = (process.env.NODE_ENV || 'development') === 'production';

const adminPassword = process.env.ADMIN_PASSWORD
  || (isProd ? null : crypto.randomBytes(12).toString('base64url'));
if (!adminPassword) throw new Error('ADMIN_PASSWORD is required to seed an admin in production');

const DEMO_ADMIN = {
  username: process.env.ADMIN_USERNAME || 'admin',
  email: process.env.ADMIN_EMAIL || 'admin@skillduels.local',
  password: adminPassword,
};
// ...
await upsertUser(authService, DEMO_ADMIN, 'admin');
if (!isProd) {                      // demo players never exist in production
  for (...) await upsertUser(authService, DEMO_PLAYERS[i], 'player', extra);
}
// Print the generated password ONCE, only when it was generated:
if (!process.env.ADMIN_PASSWORD) logger.warn(`Generated admin password (shown once): ${adminPassword}`);
```
Update `docs/CONTRACT.md §5`, README and `docs/DELIVERY.md` accordingly. If the project owner decides the fixed demo logins must stay for the two-browser demo, the minimum acceptable version is: gate the whole account section on `!isProd`, and make `npm run seed` refuse with a clear message under `NODE_ENV=production` unless `ADMIN_PASSWORD` is set.

#### SEC-02 — Seed promotes a pre-registered account to admin (High, PROTOTYPE-BLOCKER)

`server/seed/seed.js:71-78`
```js
let user = await User.findOne({ email: email.toLowerCase() });
if (!user) { ({ user } = await authService.register({ ..., role })); }
else if (user.role !== role) { user.role = role; await user.save(); }   // <-- promotes, keeps attacker's password
```
Attack: the seed email is public (repo, CONTRACT, DELIVERY). On any deployment where the seed has not yet run (or is re-run later to add content), an attacker registers `admin@skillduels.local` with their own password. When an operator runs `npm run seed`, or boots with `SEED_ON_START=true` on a DB that has users but no categories (`bootstrapService.js:34` only counts categories), that account becomes admin and the attacker already holds its password and a valid JWT.

**Fix (seed owner):**
```js
else if (user.role !== role) {
  const sameSecret = await bcrypt.compare(password, (await User.findById(user._id).select('+passwordHash')).passwordHash);
  if (!sameSecret) {
    logger.warn(`seed: ${email} already exists with a different password — NOT promoting. Remove or rename that account first.`);
    return user;
  }
  user.role = role; await user.save();
}
```
Also in `server/src/index.js:10`: `if (config.seedOnStart && !config.isProd && (await isDatabaseEmpty()))`, and make `isDatabaseEmpty()` check `User.estimatedDocumentCount() === 0` as well (or rename to `hasNoContent` and keep the user check separate).

#### SEC-03 — Weak-secret guard is a single string compare (High, PROTOTYPE-BLOCKER)

`server/src/config/env.js:52-54` — `if (config.isProd && config.jwtSecret === 'dev-secret-change-me') throw`. Probe results with `NODE_ENV=production`: `JWT_SECRET=change-me-in-production` → **accepted**; `JWT_SECRET=x` → **accepted**; unset → rejected. `docker-compose.yml:32` defaults to exactly the accepted placeholder. HS256 with a guessable secret means anyone can mint `{ sub: <adminId>, role: 'admin' }`; because `requireAuth` re-reads the role from the DB they would still need a real admin's `sub`, but the admin's id is returned by `GET /api/profile/:userId` of the seeded admin and by match/leaderboard payloads, so this is a full compromise.

**Fix (backend owner), `config/env.js`:**
```js
const WEAK_SECRETS = new Set(['dev-secret-change-me', 'change-me-in-production', 'secret', 'changeme', 'test-secret']);
if (config.isProd) {
  if (!env.JWT_SECRET) throw new Error('JWT_SECRET is required when NODE_ENV=production');
  if (WEAK_SECRETS.has(config.jwtSecret) || config.jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters and not a placeholder when NODE_ENV=production');
  }
  if (!env.MONGO_URI) throw new Error('MONGO_URI is required when NODE_ENV=production');
}
```
**Fix (packaging owner), `docker-compose.yml`:** `JWT_SECRET: ${JWT_SECRET:?Set JWT_SECRET in .env before starting the app profile}` (compose fails fast instead of defaulting), and `SEED_ON_START: ${SEED_ON_START:-false}`.

#### SEC-04 — Boot bootstrap promotes + resets an existing account; old tokens stay valid (Medium, PRODUCTION)

`server/src/services/bootstrapService.js:11-21`. Preferred behaviour: create-only; if the email exists and is not already admin, log a warning and skip. If the project owner wants "promote" semantics, add a `tokenVersion: { type: Number, default: 0 }` to `User`, include it in the JWT (`signToken`), `$inc` it in `ensureAdmin` and in the role-change route, and have `authenticateToken` reject `payload.v !== user.tokenVersion`. That single mechanism also gives you logout-everywhere and fixes the revocation gap in SEC-12.

#### SEC-05 — Unconditional `trust proxy` (Medium, PRODUCTION)

`server/src/app.js:27`. Make it configuration:
```js
// env.js
trustProxy: env.TRUST_PROXY === undefined ? false : (/^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : toBool(env.TRUST_PROXY)),
// app.js
if (config.trustProxy !== false) app.set('trust proxy', config.trustProxy);
```
Document in `.env.example`: "set `TRUST_PROXY=1` only when behind exactly one reverse proxy".

#### SEC-06 — Auth rate limits too generous; no global limiter (Medium, PRODUCTION)

`server/src/routes/auth.js:10-19`. Proposed:
```js
const loginLimiter    = rateLimit({ windowMs: 15*60*1000, limit: 10, ... });   // per IP
const registerLimiter = rateLimit({ windowMs: 60*60*1000, limit: 20, ... });
// app.js, before routers:
app.use('/api', rateLimit({ windowMs: 15*60*1000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false }));
```
Keep the `config.isTest` bypass. Production: `rate-limit-redis` store and a per-account counter (e.g., `failedLogins`, `lockedUntil` on `User`) so distributed guessing against one account is also throttled.

#### SEC-07 — Query-string token fallback (Medium, PRODUCTION)

`server/src/game/socket.js:23-25` — delete `|| socket.handshake.query?.token`. The header fallback can stay for non-browser clients.

#### SEC-08 — No socket event throttle (Medium, PRODUCTION)

Add once in `registerSocketHandlers` and call inside `handle()`:
```js
const buckets = new Map(); // socket.id -> { tokens, last }
const allow = (socket, cost = 1, rate = 10 /*per s*/, burst = 30) => {
  const b = buckets.get(socket.id) || { tokens: burst, last: Date.now() };
  const nowMs = Date.now(); b.tokens = Math.min(burst, b.tokens + ((nowMs - b.last) / 1000) * rate); b.last = nowMs;
  if (b.tokens < cost) { buckets.set(socket.id, b); return false; }
  b.tokens -= cost; buckets.set(socket.id, b); return true;
};
// in handle(): if (!allow(socket)) throw new AppError(429, 'RATE_LIMITED', 'Slow down');
// on 'disconnect': buckets.delete(socket.id)
```
Also validate `code.length <= 8` in `joinRoom` before the Map lookup.

#### SEC-09 — Matchmaking TOCTOU allows one user in two matches (Medium, PRODUCTION / cheat)

Reserve synchronously before the first `await`:
```js
// engine.js createMatch, top of function (before any await):
for (const u of users) {
  const id = u._id.toString();
  if (userMatch.has(id)) throw socketError('ALREADY_IN_MATCH', ..., { matchId: userMatch.get(id) });
}
for (const u of users) userMatch.set(u._id.toString(), 'pending');
try { /* existing body; replace userMatch.set(p.userId, live.id) */ }
catch (err) { for (const u of users) if (userMatch.get(u._id.toString()) === 'pending') userMatch.delete(u._id.toString()); throw err; }
```
and make `activeMatchFor()` return `null` for `'pending'` while `assertFree()` treats `'pending'` as busy. In `matchmaking.joinQueue` additionally guard re-entrancy per user with an `inFlight: Set<userId>` checked synchronously at entry (`ALREADY_QUEUED`/busy) and cleared in `finally`. Add a test: two concurrent `queue:join` from the same token with two opponents queued → exactly one `matched`, one `ALREADY_IN_MATCH`.

#### SEC-10 — Credentials in logs (Medium, PRODUCTION)

`index.js:20`: `logger.info(\`MongoDB: ${config.mongoUri.replace(/\/\/([^:@/]+):([^@/]+)@/, '//$1:***@')}\`)`. `seed.js:156-164`: remove `admin`/`players` password fields from `summary`; print only emails (and the generated password once per SEC-01).

#### SEC-11 — `register()` accepts `role` (Medium latent, HARDENING)

`authService.js`:
```js
async function createUser({ username, email, password, role = 'player' }) { /* current body */ }
async function register(input) { const { username, email, password } = input || {}; return createUser({ username, email, password }); }
return { register, createUser, ... };
```
Point `bootstrapService.js:24` and `seed.js:74` at `createUser`. Add to `tests/core.flow.test.js`: `register({..., role: 'admin'})` → `user.role === 'player'` and `GET /api/admin/stats` with that token → `403`.

#### SEC-12 — JWT hardening (Medium, PRODUCTION)

```js
const JWT_OPTS = { algorithms: ['HS256'], issuer: 'skillduels', audience: 'skillduels-web' };
const signToken = (user) => jwt.sign({ sub: user._id.toString(), role: user.role, v: user.tokenVersion || 0 }, config.jwtSecret,
  { algorithm: 'HS256', expiresIn: config.jwtExpiresIn, issuer: JWT_OPTS.issuer, audience: JWT_OPTS.audience });
const verifyToken = (token) => { try { return jwt.verify(token, config.jwtSecret, JWT_OPTS); } catch { return null; } };
```
Change the default `JWT_EXPIRES_IN` to `1d` in `env.js:30`, `.env.example`, `CONTRACT.md §4` (the `.env.example` comment already warns about this). Note `role` in the payload is informational only — `requireAuth` correctly uses the DB role.

#### SEC-13 — Constant-time login path (Low, PRODUCTION)

```js
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 10); // module scope
const user = await User.findOne(...).select('+passwordHash');
const ok = await bcrypt.compare(password, user ? user.passwordHash : DUMMY_HASH);
if (!user || !ok) throw unauthorized('Invalid email or password');
```

#### SEC-14 — Make the answer field fail closed (Medium, HARDENING)

`models/Question.js`:
```js
correctIndex: { type: Number, required: true, min: 0, select: false,
  validate: { validator(v) { return Number.isInteger(v) && v < (this.options?.length ?? 0); }, message: 'correctIndex out of range' } },
```
Then: every admin read adds `.select('+correctIndex')` (`routes/admin.js:167, 178, 231`), `questionService.sample()` adds `{ $project: … }` or stays as aggregate (aggregate ignores `select:false`, so it keeps working — add a comment), `toAdmin()` unchanged. Add `questionSchema.methods.toPlayer = function () { const { correctIndex, explanation, ...rest } = this.toAdmin(); return rest; }` for any future player-facing route. Keep the existing test `expect(JSON.stringify(cats.body)).not.toContain('correctIndex')` and extend it to `match:state` in `question` phase and to `GET /api/matches/:id` while active.

#### SEC-15 — Strict numeric validation (Low, HARDENING)

`routes/admin.js:61-65, 75-79`:
```js
const ci = body.correctIndex;
if (typeof ci !== 'number' || !Number.isInteger(ci) || ci < 0) details.correctIndex = 'correctIndex must be a non-negative integer';
// same pattern for timeLimitMs
```

#### SEC-16 — Bound the finalising retry; make stats atomic (Low, PRODUCTION)

`resultService.js:26-30`: add an `attempt` parameter; after ~20 attempts (5 s) set `status: 'abandoned', endReason: 'abandoned'` with `findOneAndUpdate({ _id, status: 'finalizing' })` and return that. Wrap the per-player block so a failure after the claim reverts to `status: 'active'` (or marks abandoned) instead of leaving `finalizing`. Replace `$set: { stats: newStats }` with `$inc` for the counters and `$set`/`$max` for `currentWinStreak`, `bestWinStreak`, `dailyStreak`, `lastPlayedAt`.

#### SEC-17 / SEC-18 / SEC-23 / SEC-24 — one-liners (HARDENING)

- `routes/admin.js`: accept `{ requireAuth, requireRole }` in `adminRouter(...)` and call `router.use(requireAuth, requireRole('admin'))` first; `logger.info('admin', { actor: req.user.id, action: 'role', target: req.params.id, role })` in the role route.
- `app.js:50`: drop the `includes('*')` branch (or map `'*'` to `origin: true` only when `!config.isProd`); `env.js`: throw if `isProd && clientOrigins.includes('*')`.
- `errorHandler.js:21`: `details: Object.fromEntries(Object.keys(err.keyValue || {}).map((k) => [k, 'Already in use']))`.
- `authService.js:31`: `password.length > 72` → reject with "at most 72 characters".

### 2.3 Verified controls (correct as implemented)

| Checklist | Evidence |
|---|---|
| J1 secret not in source (dev fallback only) | `config/env.js:29`; `.env` ignored by `.gitignore`; repo grep for `mongodb+srv://` / secret literals clean apart from SEC-01/SEC-03 placeholders. |
| J4/J6 minimal payload; user re-loaded from DB per request | `authService.js:13, 78-83`; `middleware/auth.js:17`. Role claim is never trusted — a demoted admin loses access on the next request. |
| J5 bearer header only on HTTP | `middleware/auth.js:5-10`; client `Authorization: Bearer` (`client/src/api`). |
| J7 tokens not logged | `morgan` formats do not include headers; no `console.log(req.headers)` anywhere. |
| P1 bcrypt cost 10 (4 in test) | `authService.js:50`. |
| P2 `passwordHash` `select:false` + explicit `toPublic()` on every user response | `models/User.js:36, 52-83`; grep: no `res.json(user)` of a raw document. `leaderboardService.js:33` projects `username xp stats createdAt` only. |
| P3 length 8–128 | `authService.js:31` (see SEC-24 for the 72-byte note). |
| P4 generic 401 for both failure modes | `authService.js:72-74` (timing: SEC-13). |
| P5 normalisation + unique indexes + E11000 → 409 | `models/User.js:34-35`; `authService.js:39-48, 54-58`; `errorHandler.js:20-22`. |
| R1/R2 role enum; register route whitelists body | `models/User.js:37`; `routes/auth.js:25` (latent: SEC-11). Test `core.flow.test.js:32` asserts default `player`. |
| R3 all admin mutations behind `requireAuth + requireRole('admin')` | `app.js:70`; test `core.flow.test.js:60-61` (player → 403). |
| R5 no player-writable profile endpoint exists | `routes/profile.js` is GET-only; `xp`/`badges`/`stats` only mutate via `resultService`. |
| R6 no player route returns `Question` documents | `routes/categories.js` returns counts only; `questionService.sample()` is only called by the engine. |
| S1/S2/S3 socket handshake auth; identity from `socket.data`; `user:<id>` room | `socket.js:21-35, 66`; handlers pass `userId` from `socket.data`, never from payload (`socket.js:95-123`). |
| S4 match room membership requires participation | `engine.js:366-379` (`NOT_PARTICIPANT`), both in-memory and DB fallback. |
| S5/S6/I5 server-authoritative question deadline; late answers rejected; stale timer guard | `engine.js:203-229, 289-291 (150 ms grace), 218`; tests `core.flow.test.js:179-187` (`QUESTION_CLOSED`). |
| S8 Socket.IO CORS mirrors HTTP allow-list | `socket.js:12`. |
| S9 disconnect ≠ forfeit; reconnect replays `match:state`; opponent told | `socket.js:85-92, 126-137`; `engine.js:353-363`. |
| S10 socket payload validation | `socket.js:106, 112, 121` (ObjectId), `engine.js:277-295` (integers, range, phase). |
| S11 multiple sockets per user share one queue/match identity | `presence.js`; `matchmaking.js:79-83`. |
| C1 CORS allow-list from env with `credentials:true` (no `*` by default) | `app.js:46-55`. |
| C3/C4 Helmet, `x-powered-by` off, CSP when serving the SPA | `app.js:26-45`. |
| L4 body limit | `app.js:56` (`200kb`). |
| L6 one queue entry per user; cannot self-match; cannot queue while in a match | `matchmaking.js:49-53, 79-83, 88`. Test `core.flow.test.js:136`. |
| A1-A3 (behavioural) `correctIndex` absent from `match:state` during `question` phase; present only in `reveal` | `engine.js:64-84`; tests `core.flow.test.js:146-147, 181`. |
| A5 active-match REST view omits questions entirely | `routes/matches.js:20-23` (`toSummary()` has no questions; `toReview()` only when finished/abandoned). |
| A7 admin question list is admin-only | `app.js:70` + `routes/admin.js:147-182`. |
| I1 answer-once: synchronous in-memory reservation **and** atomic Mongo guard | `engine.js:283-287, 303, 308-315` (`answers: { $not: { $elemMatch } }`); duplicate ack is read-only. Test `:171`. |
| I2 finish-once via atomic `active → finalizing` claim; result read back from the DB | `resultService.js:16-32`; in-memory `live.finishing` promise `engine.js:232`. |
| I3 XP via `$inc` | `resultService.js:99`. |
| I6 register race → 409 | `authService.js:54-58`. |
| I7 reconnect replay is a pure read | `engine.js:366-373`. |
| I8 weekly XP upsert keyed `(userId, weekKey)` with unique index | `models/WeeklyScore.js:17`; `resultService.js:104-108`. |
| V1/V2 whitelisting validators for every admin body; `escapeRegex` on search; search length capped | `routes/admin.js:11-86, 164, 260, 308`. |
| V3 ObjectId params → 400 | `middleware/validate.js`; applied on every `:id` route. |
| V4 no operator injection: every value reaching a query is `typeof`-checked, enum-checked or ObjectId-validated; `strictQuery: true` | `authService.js:25-33, 64-71`; `routes/admin.js:152-165`; `db/connect.js:5`. |
| V6 central error handler; no stack traces to clients; 500 body generic | `middleware/errorHandler.js`. |
| V7 no HTML sinks in the client | `rg dangerouslySetInnerHTML client/src` → none. |
| K1 `.env.example` with placeholders; `.env*` ignored; generation command documented | root `.env.example`, `server/.env.example`, `.gitignore`. |
| AC-01 same question set | questions snapshotted on the `Match` document at creation (`engine.js:117-136`). |
| AC-02/FR-05 score authority | server computes `correct`/`points`, broadcasts `match:score` to both `user:<id>` rooms (`engine.js:298-336`). |
| AC-04 exactly-once XP | SEC-I2 above; test `core.flow.test.js:208-217`. |
| AC-06 no question cache | `questionService.sample()` uses `$sample` per match creation. |

### 2.4 Known prototype limitations (accepted if documented in README / DELIVERY)

1. Stateless HS256 JWT, default lifetime `7d` (recommend `1d`), no refresh token, no server-side revocation; logout is client-side. (SEC-12)
2. Token stored in `localStorage` on the client. (SEC-21)
3. Rate limiting is in-memory, per process, IP-based, and only on auth routes. (SEC-06/SEC-25)
4. Match engine, matchmaking queue, presence and room codes are in-process; single instance only; active matches are marked `abandoned` on restart with no XP. (SEC-25; CONTRACT §3.5.7)
5. `match:answer` ack discloses correctness before the reveal phase; a player controlling two accounts can self-match and farm XP — there is no device/IP de-duplication. (SEC-19)
6. No email verification, password reset, MFA, account lockout, or audit log.
7. Admin bootstrap is env-driven on boot (`ADMIN_EMAIL`/`ADMIN_PASSWORD`); with SEC-04 fixed it is create-only.
8. `docker-compose.yml` is a laptop stack: unauthenticated Mongo on `27017`, `SERVE_CLIENT=true`, no TLS. HTTPS/HSTS must be terminated by a reverse proxy in any real deployment, with `TRUST_PROXY` set accordingly (SEC-05).
9. The seed's fixed demo accounts — **only** acceptable once SEC-01/SEC-02 are fixed so they cannot exist in production and cannot be pre-registered into admin.

### 2.5 Files audited

`server/src/app.js`, `server.js`, `index.js`, `config/env.js`, `db/connect.js`, `middleware/{auth,errorHandler,validate}.js`, `models/{User,Question,Category,Match,WeeklyScore,index}.js`, `routes/{auth,admin,categories,leaderboard,profile,matches,badges,health}.js`, `services/{authService,bootstrapService,questionService,leaderboardService,rankService,badgeService}.js`, `game/{socket,engine,matchmaking,presence,resultService,scoring}.js`, `utils/*.js`, `seed/seed.js`, `tests/setup/*.js`, `tests/core.flow.test.js` (assertions only), root `.env.example`, `server/.env.example`, `docker-compose.yml`, `.gitignore`, `client/src/lib/{socket,storage}.js` (token transport only).

### 2.6 Suggested regression tests (for the test owner)

1. `POST /api/auth/register` with `role: 'admin'` → `user.role === 'player'`; `GET /api/admin/stats` → 403. (SEC-11)
2. `loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'change-me-in-production' })` throws; `JWT_SECRET: 'x'.repeat(31)` throws; 32+ random chars passes. (SEC-03)
3. Socket connect with `query: { token }` only → `connect_error UNAUTHORIZED` after SEC-07.
4. Same user: two concurrent `queue:join` with two opponents queued → exactly one `matched`, the other `ALREADY_IN_MATCH`/busy; `GET /api/profile` after both finish shows XP from one match. (SEC-09)
5. `match:state` during `question` phase, `GET /api/matches/:id` while active, and `GET /api/categories` → `JSON.stringify(body)` does not contain `correctIndex` or `explanation` (extend existing assertion). (SEC-14)
6. Admin `POST /api/admin/questions` with `correctIndex: null` → 400. (SEC-15)
7. Seed run twice against a DB where `admin@skillduels.local` was pre-registered with a different password → that user is **not** admin afterwards. (SEC-02)
