# SkillDuels server

Express + Mongoose + Socket.IO backend for SkillDuels. The HTTP API and realtime protocol are
specified in [`../docs/CONTRACT.md`](../docs/CONTRACT.md); this file explains how the server is
put together and how to run it on its own.

## Layout

```
server/
  src/
    index.js            process entry: boot, optional seed-on-start, signal handling
    server.js           createServer(): wires DB, services, Express, Socket.IO (no side effects on require)
    app.js              createApp(): Express app factory (helmet, CORS, routes, error envelope)
    config/env.js       loadConfig(): typed env with production guards
    db/connect.js       Mongo connection (strictQuery 'throw', awaits index builds)
    models/             User, Category, Question, Match (question snapshot + answers), WeeklyScore
    middleware/         requireAuth / requireRole (role re-read from DB per request), validation, error handler
    routes/             auth, categories, leaderboard, profile, matches, badges, admin, health
    services/           authService (JWT/bcrypt), leaderboardService, rankService, badgeService, questionService, bootstrapService
    game/
      engine.js         authoritative in-memory match engine (phases, timers, answer scoring, reconnect state)
      matchmaking.js    queue + private rooms (per-user, serialised)
      resultService.js  crash-safe finalisation: claim → compute once → idempotent credit → commit; stale recovery
      scoring.js        pure scoring / XP rules (unit tested)
      socket.js         Socket.IO auth middleware and event handlers (ack envelope)
      presence.js       user ↔ socket bookkeeping
  seed/seed.js          idempotent seed (categories, question bank, dev accounts)
  data/questions.json   question bank (45 questions, 3 categories)
  tests/                Jest suites + harness (tests/setup/testServer.js)
  test/                 node:test suites (HTTP + two-player realtime acceptance)
```

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | nodemon on `src/` (needs a MongoDB at `MONGO_URI`) |
| `npm start` | `node src/index.js` |
| `npm run seed` | idempotent seed; `npm run seed:reset` wipes content/progress first (sets `ALLOW_SEED_RESET=true`; refused in production) |
| `npm test` | Jest (`tests/`) **and** node:test (`test/`) with `mongodb-memory-server`; set `MONGO_URI_TEST` to use a real instance |
| `npm run lint` | ESLint |

Match pacing and every other setting comes from the environment — see `.env.example` at the
repository root and CONTRACT §4. Tests shorten the pacing through `tests/setup/jest.setup.js`.

## Design notes

- **Server-authoritative play.** Phase deadlines (`phaseEndsAt`) are computed on the server; clients only
  render countdowns from the server clock. Answers are timestamped on receipt, scored once, persisted with a
  single atomic `updateOne` (dedupe filter + `$push`/`$inc`) **before** the ack, then broadcast as `match:score`.
- **Same questions, no leaks.** Questions are sampled from MongoDB at match creation and snapshotted on the
  `Match` document. `correctIndex` is `select: false` everywhere and only appears in the reveal phase and in
  finished-match reviews.
- **Exactly-once results.** Finalisation claims the match (`active → finalizing`), stores the computed outcome on
  the match, credits each user/weekly row behind a per-match idempotency marker, then commits `finished`. A crash
  at any point is resumed at boot or by a 60-second sweep without double-crediting.
- **Reconnect recovery.** Membership is per user, not per socket. A reconnecting socket receives
  `session:ready.activeMatchId` and a full `match:state` (including its own answer for the current question).

## Prototype limitations

- Match timers, the queue and rooms live in process memory: one server process only; a restart abandons
  active matches (no XP). Production would persist `phaseEndsAt` and resume, and use a Socket.IO adapter.
- JWTs are stateless (1-day default, no refresh/revocation). Roles are re-read per request, so demotion is immediate.
- Default development credentials (`admin@skillduels.local` / `Admin123!`, demo players) exist only outside
  `NODE_ENV=production`; production requires `ADMIN_EMAIL`/`ADMIN_PASSWORD` and a ≥ 32-character `JWT_SECRET`.
- Rate limiting is per process and IP based (`TRUST_PROXY` must be set behind a proxy).
- Immediate `correct`/`points` feedback in the `match:answer` ack and live opponent `correctCount` are by design
  (FR-05) even though a player running two accounts could exploit them; the participation gate limits XP farming.
- Category deletion cascades to its questions; finished-match history is unaffected (questions are snapshotted).
- Indexes are created automatically at boot (`autoIndex`) and never dropped: a long-lived development database that
  has seen older schema versions may keep obsolete indexes. Drop them manually (or drop the dev database and re-seed);
  a production deployment would run `Model.syncIndexes()` as a deploy step with `autoIndex` off.
- The boot sweep abandons **every** `active` match in the database because it assumes a single server process;
  running two instances against one database is not supported.
- Answer writes have no client-visible time bound: during a database hang the `match:answer` ack waits for the driver
  timeout instead of returning a retryable error.
- Password hashing (bcrypt cost 10) runs on the event loop; bursts of registrations/logins can delay match ticks by
  up to ~1 s on a small machine. Leaderboard positions are computed on every `/auth/*` and `/profile` response
  (cheap at prototype scale, not cached).

## Failure semantics (what players see)

| Situation | Behaviour |
| --- | --- |
| Opponent disconnects mid-match | Timer keeps running; they can reconnect and continue; leaving via `match:leave` forfeits. |
| Database unreachable when a match ends | Answers are already durable; the engine retries for ~10 s, then sends `match:state` with `resultPending: true` and keeps retrying every 15 s. `match:finished` arrives once settled; the result then also appears in match history. |
| Process crashes mid-finalisation | The match stays `finalizing`; the next boot (or the periodic sweep) resumes it without double-crediting XP. |
| Process crashes mid-match | The match is marked `abandoned` at next boot (no XP) because timers were in memory. |
| Graceful shutdown (SIGTERM) | Live matches are abandoned, players receive a terminal `match:finished`/`match:state`, sockets close with `transport close` so clients auto-reconnect. |
| `GET /api/health` | `200 ok` when MongoDB is connected, `503 degraded` otherwise (readiness probe). |
