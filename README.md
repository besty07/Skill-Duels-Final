# SkillDuels

Real-time, head-to-head quiz battles for competitive learning. Two players are matched in a skill category, answer the same timed questions at the same time, see each other's score change live, and earn XP, ranks and badges that feed a global and a weekly leaderboard. Admins manage categories and questions from a built-in panel.

Stack: **React 18 + Vite + TypeScript** (client) · **Node.js + Express + Socket.IO** (server) · **MongoDB + Mongoose** (persistence) · **JWT** (auth).

This README covers local setup, the two-browser demo, admin bootstrap, commands, architecture and known limitations. Deeper references live in [`docs/`](docs/) — see [Documentation index](#documentation-index).

---

## Contents

1. [Feature status](#feature-status)
2. [Prerequisites](#prerequisites)
3. [Quick start](#quick-start)
4. [Configuration](#configuration)
5. [Database options](#database-options)
6. [Seeding and admin bootstrap](#seeding-and-admin-bootstrap)
7. [Two-browser local demo](#two-browser-local-demo)
8. [Commands and tests](#commands-and-tests)
9. [Architecture](#architecture)
10. [API pointers](#api-pointers)
11. [Security notes and known limitations](#security-notes-and-known-limitations)
12. [Running the built client from Express](#running-the-built-client-from-express)
13. [Troubleshooting](#troubleshooting)
14. [Documentation index](#documentation-index)

---

## Feature status

Requirement IDs refer to the project specification. "In code" means the implementation exists in this repository; it is **not** a claim that it has been verified end-to-end. The verified status of each item, with test and file references, is maintained in [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md).

| ID | Requirement | Priority | In code |
|---|---|---|---|
| FR-01 | Register and log in | Must | `POST /api/auth/register`, `POST /api/auth/login`, bcrypt + JWT (`server/src/services/authService.js`) |
| FR-02 | XP and rank on profile | Must | `User.xp`, tier + position computed server-side (`services/rankService.js`, `services/leaderboardService.js`), `GET /api/profile` |
| FR-03 | Two-player quiz matches | Must | Queue and private-room matchmaking (`server/src/game/matchmaking.js`), `Match` with exactly two players |
| FR-04 | Countdown timer per question | Must | Server-owned deadline per phase (`server/src/game/engine.js`); client timer is display-only (`client/src/hooks/useCountdown.ts`) |
| FR-05 | Live score updates for both players | Must | `match:score` broadcast to the match room on every accepted answer |
| FR-06 | Global leaderboard by XP | Must | `GET /api/leaderboard/global`, indexed `xp desc, wins desc, createdAt asc` |
| FR-07 | Weekly rankings | Should | `GET /api/leaderboard/weekly`, `WeeklyScore` collection keyed by ISO week |
| FR-08 | Skill categories | Must | `Category` model; questions reference `categoryId`; seed ships Technical, Aptitude, Logical Reasoning |
| FR-09 | Admin panel for categories and questions | Must | `/api/admin/**` behind `requireRole('admin')`; React pages under `/admin` |
| FR-10 | Badges and bonus XP for participation | Should | 9-badge catalog and XP breakdown applied at match finalisation (`server/src/game/scoring.js`, `services/badgeService.js`) |

**Demo video:** [`docs/demo-assets/skillduels-demo.mp4`](docs/demo-assets/skillduels-demo.mp4) (H.264, 1920×1080, 30 fps, 120.5 s, 4.3 MB; same cut as [`skillduels-demo.webm`](docs/demo-assets/skillduels-demo.webm)). It is a real screen recording of the running prototype — two independent player sessions plus the admin, driven through headless Chromium by [`docs/demo-assets/record-demo.mjs`](docs/demo-assets/record-demo.mjs). [`docs/DEMO.md`](docs/DEMO.md) has the timecoded shot list mapped to AC-01..AC-06, the presenter script, exactly what post-production did, the verification performed on the files, known caveats visible in the footage, and how to re-record. `poster.png`, `contact-sheet.png` and `stills/` next to it are unedited frames. The `.gitignore` excludes stray `*.mp4`/`*.webm` but re-includes `docs/demo-assets/**`, so the video ships with the repository.

---

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | **18.17 or newer** (`engines` in `package.json`); developed against 20.x | npm workspaces require npm 7+; npm 9/10 ships with Node 18/20. |
| npm | 9+ | Comes with Node. |
| MongoDB | 6.x or 7.x | Any of: Docker (recommended, see below), a local `mongod`, or a hosted instance. The compose file uses `mongo:7`. |
| Docker + Docker Compose v2 | optional | Only needed if you want the one-command database. |

Check: `node -v`, `npm -v`, and either `docker compose version` or `mongod --version`.

Supported browsers: current Chrome, Edge, Firefox and Safari on desktop; the layout is intended to remain usable at tablet widths (NFR-06). Two separate browser profiles or one normal plus one private window are needed to run two players on one machine (see [Two-browser local demo](#two-browser-local-demo)).

---

## Quick start

From the repository root:

```bash
# 1. Install all workspaces (root, server, client) in one go
npm install

# 2. Create your local env file (defaults work for local development)
cp .env.example .env

# 3. Start MongoDB (Docker). Skip if you already run mongod on 27017.
npm run db:up            # = docker compose up -d mongo

# 4. Load demo categories, 45 questions, one admin and three demo players
npm run seed

# 5. Run server (http://localhost:4000) and client (http://localhost:5173) together
npm run dev
```

Open <http://localhost:5173>. Register two accounts in two browser windows and follow the [demo walkthrough](#two-browser-local-demo).

What `npm run dev` does: `concurrently` starts `nodemon server/src/index.js` and `vite` in `client/`. The Vite dev server proxies `/api` and `/socket.io` to `http://localhost:4000`, so the browser only ever talks to port 5173 and no CORS configuration is needed in development.

To run the two halves in separate terminals instead:

```bash
npm run dev:server       # or: cd server && npm run dev
npm run dev:client       # or: cd client && npm run dev
```

Health check: `curl http://localhost:4000/api/health` → `{"status":"ok","db":"connected",...}`.

---

## Configuration

All configuration is through environment variables. Copy [`.env.example`](.env.example) to `.env` at the repository root; every variable is optional and the defaults below are what the code uses when a variable is unset (`server/src/config/env.js`).

**Load order.** The server reads `<repo root>/.env` first (without overriding variables already set in the shell), then `server/.env`, which **overrides** both ([`server/.env.example`](server/.env.example) explains when that is useful). The client reads `client/.env` through Vite ([`client/.env.example`](client/.env.example)); only `VITE_*` variables reach the browser.

### Server

| Variable | Default | Purpose |
|---|---|---|
| `NODE_ENV` | `development` | `production` enables the `JWT_SECRET` guard and `combined` request logs; `test` disables rate limiting and request logs. |
| `PORT` | `4000` | HTTP + Socket.IO port. |
| `MONGO_URI` | `mongodb://localhost:27017/skillduels` | Mongoose connection string. |
| `JWT_SECRET` | `dev-secret-change-me` | HS256 signing key. **In `NODE_ENV=production` the server refuses to start unless this is a non-default value of at least 32 characters.** |
| `JWT_EXPIRES_IN` | `1d` | Access-token lifetime (jsonwebtoken duration string). No refresh token exists; see [limitations](#security-notes-and-known-limitations). |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Allowed CORS / Socket.IO origin(s); comma-separated list accepted. |
| `SERVE_CLIENT` | `false` | Serve `client/dist` from Express with an SPA fallback (see [below](#running-the-built-client-from-express)). |
| `LOG_LEVEL` | `info` | `error` · `warn` · `info` · `debug`. |
| `TRUST_PROXY` | unset (off) | Express `trust proxy`. Set `1` (one hop) or an Express value such as `loopback` when running behind a reverse proxy so rate limiting and logs see real client IPs. Leave off when clients connect directly. |
| `MATCH_QUESTION_COUNT` | `7` | Questions per match (fewer if the category has fewer active questions; minimum 1). |
| `MATCH_COUNTDOWN_MS` | `3000` | Pre-match countdown. |
| `MATCH_REVEAL_MS` | `3000` | Answer-reveal pause between questions. |
| `MATCH_QUESTION_MS` | `15000` | Fallback time limit for questions without their own `timeLimitMs` (seeded questions set 15000). |
| `MATCH_QUESTION_MS_CAP` | `0` (no cap) | Upper bound applied to **every** question's time limit at match creation. `8000` makes all questions at most 8 s without editing stored questions. |
| `ROOM_TTL_MS` | `600000` | Private room codes expire after 10 minutes if nobody joins. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_USERNAME` | unset, unset, `admin` | If **both** email and password are set: create that admin on start-up, or sync the password of an existing admin with that email. Never promotes an existing non-admin. Also used by the seed instead of its demo admin. |
| `SEED_ON_START` | `false` | Run the seed on start-up when the database has no categories. **In `NODE_ENV=production` it is ignored (with a warning) unless `ADMIN_EMAIL` and `ADMIN_PASSWORD` are set**, and then seeds content plus that admin only — no demo players. |
| `MONGO_URI_TEST` | unset | Use a real (throwaway) database for `npm test` instead of `mongodb-memory-server`. |

### Client (Vite)

| Variable | Default | Purpose |
|---|---|---|
| `VITE_DEV_PROXY_TARGET` | `http://localhost:4000` | Where the dev server proxies `/api` and `/socket.io`. Development only. |
| `VITE_API_URL` | empty (same origin) | Absolute API origin for a built client hosted separately from the API. |

### Rules

- `.env` and `.env.*` are git-ignored; only the three `.env.example` files are committed. Do not commit credentials, tokens or connection strings (NFR-03).
- Generate a real secret: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.
- Match pacing variables are read when the server starts; restart after changing them. Shortening them (for example `MATCH_QUESTION_COUNT=3 MATCH_QUESTION_MS_CAP=8000`) makes manual testing much faster.

---

## Database options

Pick one. The server only needs a reachable `MONGO_URI`; it creates collections and indexes itself on first use (Mongoose `autoIndex`).

**Docker Compose (recommended for development)**

```bash
npm run db:up                        # docker compose up -d mongo  → localhost:27017, volume "mongo-data"
docker compose logs -f mongo         # watch it come up
npm run db:down                      # docker compose down (data volume is kept)
docker compose down -v               # ...and delete the data
```

**Plain Docker (no compose)**

```bash
docker run -d --name skillduels-mongo -p 27017:27017 -v skillduels-mongo-data:/data/db mongo:7
```

**Local install.** Install MongoDB Community 6/7 for your OS and make sure `mongod` listens on 27017, or set `MONGO_URI` accordingly.

**Hosted (Atlas or similar).** Set `MONGO_URI=mongodb+srv://<user>:<password>@<cluster>/skillduels` in `.env` — never in source or `.env.example`.

Inspect data: `docker exec -it skillduels-mongo mongosh skillduels` then e.g. `db.users.find({}, {username:1, xp:1, role:1})`.

---

## Seeding and admin bootstrap

There are two independent ways to get an admin account. Read both; the first uses fixed demo passwords unless you override them.

### A. `npm run seed` — demo content and demo accounts

```bash
npm run seed            # idempotent: upserts categories by slug, questions by (category, text)
npm run seed:reset      # from server/: ALLOW_SEED_RESET=true node seed/seed.js --reset — deletes categories,
                        # questions, matches and weekly scores, zeroes every user's XP/badges/stats, then
                        # re-seeds. Refuses without ALLOW_SEED_RESET=true and always in production.
```

`server/seed/seed.js` loads `server/data/questions.json` (3 categories × 15 questions = 45 questions: Technical, Aptitude, Logical Reasoning; see [`docs/CONTENT.md`](docs/CONTENT.md)) plus any `server/seed/data/*.json` files, and creates these accounts. **Outside production the passwords are fixed and visible in the source code:**

| Role | Username | Email | Password |
|---|---|---|---|
| admin | `admin` (or `ADMIN_USERNAME`) | `admin@skillduels.local` (or `ADMIN_EMAIL`) | `Admin123!` (or `ADMIN_PASSWORD`) |
| player | `ada` | `ada@skillduels.local` | `Player123!` |
| player | `linus` | `linus@skillduels.local` | `Player123!` |
| player | `grace` | `grace@skillduels.local` | `Player123!` |

If `ADMIN_EMAIL` / `ADMIN_PASSWORD` (/ `ADMIN_USERNAME`) are set in the environment the seed uses them for the admin instead of the demo values; otherwise it logs a warning that the default demo password is in use. The demo players are given sample XP, stats and badges so the leaderboard is not empty on first run; re-running the seed leaves a demo player's progress alone once they have actually played a match.

With `NODE_ENV=production` the seed **refuses to run unless `ADMIN_EMAIL` and `ADMIN_PASSWORD` are set, and never creates the demo players.** Everywhere else, treat the credentials above as public: use the seed only against local or disposable databases, or set the `ADMIN_*` variables before running it.

`SEED_ON_START=true` makes the server run the same seed on boot when the database has no categories. In production this only happens when `ADMIN_EMAIL` and `ADMIN_PASSWORD` are also set (and then without demo players); otherwise it is ignored with a logged warning.

### B. `ADMIN_EMAIL` / `ADMIN_PASSWORD` — your own admin, no demo content

Set both in `.env` (optionally `ADMIN_USERNAME`, default `admin`) and start the server. On every start-up `server/src/services/bootstrapService.js`:

- creates the account with `role: "admin"` if the email is unknown;
- if the email already belongs to an **admin**, syncs that account's password to `ADMIN_PASSWORD` when it differs;
- if the email belongs to a **non-admin** player, logs a warning and does **not** promote it (use option C from another admin instead).

Nothing happens if either variable is missing. This is the mechanism to use for any non-local deployment; keep the values in `.env`, not in source.

### C. Promote an existing player from the admin API

Once you have one admin: `PATCH /api/admin/users/:id/role` with `{ "role": "admin" }` (you cannot demote yourself). There is no "first registered user becomes admin" shortcut and no self-service promotion route.

### Add your own questions

Through the UI (`/admin/questions`), through the API (`POST /api/admin/questions` or `/api/admin/questions/bulk` — examples in [`docs/API.md`](docs/API.md) §10), or by adding a JSON file to `server/seed/data/` and re-running `npm run seed` (format in [`docs/CONTENT.md`](docs/CONTENT.md)). New questions are eligible for the very next match in their category — questions are sampled from the database when a match is created, not cached (AC-06).

---

## Two-browser local demo

This walks through every acceptance criterion with two players on one machine. Each browser session needs its own JWT, so use **two different browser profiles, two different browsers, or one normal plus one private/incognito window** — two tabs in the same window share `localStorage` and would be the same player.

Prerequisites: `npm run dev` is running and the database is seeded (or you will create a category and a few questions as admin first).

Optional speed-up for a demo: before starting the server set `MATCH_QUESTION_COUNT=5` and `MATCH_QUESTION_MS_CAP=10000` in `.env` (a default match is 7 questions × up to 15 s + 3 s reveal each ≈ 2–2.5 minutes; the cap shortens the seeded 15 s questions without editing them).

| Step | Window | Do this | Expect | Proves |
|---|---|---|---|---|
| 1 | A | Go to <http://localhost:5173/register>, create `alice` with any email and an 8+ character password. | Redirect to `/dashboard` showing XP 0, tier Bronze, no badges. | FR-01, FR-02 |
| 2 | B (private window) | Go to <http://localhost:5173/login> and sign in as the seeded player `ada@skillduels.local` / `Player123!` (or register `bob`). | Dashboard with that player's own XP and rank. | FR-01 |
| 3 | A | Open **Duel** in the sidebar (`/play`). Pick a category (e.g. Technical) in the drop-down and click **Find match**. | Status shows waiting for an opponent (with a **Leave queue** button); the socket has joined the queue. | FR-08, FR-03 |
| 4 | B | Open **Duel**, choose the **same category** (or leave **Any category**), click **Find match**. | Both windows navigate to `/battle/<matchId>` and show a 3-second countdown. | FR-03, AC-01 |
| 5 | A + B | Place the windows side by side. Confirm the question text and options are identical in both. | Same question, same options, same timer deadline. | AC-01 |
| 6 | A | Answer question 1. Do **not** touch window B. | A's score changes in **B's** window immediately, without reload. B can still answer. | FR-05, AC-02, NFR-01 |
| 7 | B | Answer question 2 first, then A answers. | Both scores update on both sides; once both have answered the reveal starts early. | FR-05 |
| 8 | A + B | Let question 3 run out with **no** answer from either player. | At 0 the question closes, the correct answer is revealed, then play advances by itself. | FR-04, AC-03 |
| 9 | A + B | Finish the remaining questions. | Result panel in both windows: winner or draw, final scores, XP breakdown (+50 win / +30 draw / +15 participation, +10 per correct answer, +20 first duel of the day, bonuses), any new badge (`Debut` on a first match). A player who answered nothing gets the result on their record but no XP or badges; if nobody answered, the match ends `abandoned`. | AC-04, FR-10 |
| 10 | A | Go to `/profile` and `/dashboard`. | XP, tier and position reflect the result just recorded. | FR-02, AC-04 |
| 11 | A | Open `/leaderboard`. | Players ordered by XP (ties by wins); switch to the **This week** tab to see XP earned this ISO week. | FR-06, FR-07, AC-05 |
| 12 | A | Log out, log in as `admin@skillduels.local` / `Admin123!` (or your `ADMIN_EMAIL`). Open **Admin → Questions** (`/admin/questions`), click **New question**, fill the form for the category you played and click **Add question**. | Question appears in the list; `/admin/categories` shows the increased count. | FR-09 |
| 13 | A + B | Queue again in that category (B can stay logged in as `ada`). | The new question can be served in this match — questions are sampled from the database at match creation. With 15+ questions and 7 per match it may take a couple of matches to appear; temporarily set `MATCH_QUESTION_COUNT=16` or add it to a new category with only that question to make it deterministic. | AC-06 |

**Private room instead of the queue.** On the Duel page, **Create room** returns a 6-character code; the other player enters it under **Join room**. The room expires after `ROOM_TTL_MS` (10 min) if nobody joins. Useful when other developers might be in the public queue.

**Disconnect / reconnect.** Reload window B mid-match: the match keeps running on the server and B's unanswered questions time out with 0 points. On reconnect `session:ready` carries `activeMatchId`; reloading `/battle/<id>` re-attaches with `match:join` and receives the current `match:state`, and from any other page the Duel page shows a **Rejoin match** link. Closing the tab does *not* forfeit; the **Forfeit** button does (the leaver loses and still receives participation XP, provided they answered at least one question).

**Restarting the server mid-match** marks the match `abandoned` and awards no XP — a documented prototype limitation (see below).

---

## Commands and tests

Root scripts (`package.json`, npm workspaces `server` + `client`):

| Command | What it does |
|---|---|
| `npm install` | Installs root, server and client dependencies. |
| `npm run dev` | Server (nodemon, :4000) + client (Vite, :5173) in one terminal. |
| `npm run dev:server` / `npm run dev:client` | Each half alone. |
| `npm start` | Production-style server: `node server/src/index.js` (no watch). |
| `npm run build` | Type-checks and builds the client into `client/dist`. |
| `npm run seed` | Seeds demo content and accounts (see above). |
| `npm test` | Server test suite (Jest). |
| `npm run test:client` | Client test suite (Vitest). |
| `npm run lint` | ESLint in server and client. |
| `npm run db:up` / `npm run db:down` | Start/stop the compose MongoDB container. |

Server (`cd server`): `npm run dev`, `npm start`, `npm run seed`, `npm run seed:reset`, `npm test`, `npm run test:watch`, `npm run lint`.

Client (`cd client`): `npm run dev`, `npm run build`, `npm run preview`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:watch`.

### Server tests

```bash
npm test                 # from root, or: cd server && npm test
```

- `npm test` in `server/` runs **two** suites in sequence: `test:jest` (Jest, `--runInBand --forceExit`, files under `server/tests/`) and `test:node` (`node --test`, files under `server/test/`). Both run with `NODE_ENV=test`. Each can be run alone: `npm run test:jest`, `npm run test:node`.
- Both suites boot a **real HTTP + Socket.IO server on an ephemeral port** through `createServer()` and drive it with `supertest` / `socket.io-client` (Jest harness: `tests/setup/testServer.js`).
- Database: **`mongodb-memory-server`** by default. On first run it downloads a MongoDB binary (~100 MB) into `~/.cache/mongodb-binaries`; this needs network access and may take a minute. If downloads are blocked, set `MONGO_URI_TEST` to an **empty, disposable** database — the suites delete collections. No `mongod` needs to be installed otherwise.
- Match pacing is shortened automatically in tests (`tests/setup/jest.setup.js`: 3 questions, 150 ms countdown/reveal, 1.5 s per question; `MATCH_QUESTION_MS_CAP` is available for the same purpose) so full-match flows complete in seconds.
- Current files: `tests/scoring.unit.test.js` (pure scoring/XP rules), `tests/core.flow.test.js` (auth, categories, matchmaking, full match, leaderboard, admin), `test/api.test.js` (HTTP API) and `test/realtime.test.js` (socket protocol). `ls server/tests server/test` is authoritative.

### Client tests

```bash
npm run test:client      # from root, or: cd client && npm test
```

Vitest + jsdom + Testing Library. Tests live in `client/src/__tests__/` and are type-checked separately (`tsconfig.test.json`) so they never block the production build. Lint includes `eslint-plugin-jsx-a11y`.

### End-to-end smoke test against a running server

```bash
npm run dev:server        # or any running instance with a seeded database
SMOKE_API_URL=http://localhost:4000 node scripts/smoke.mjs
```

`scripts/smoke.mjs` registers two fresh players, logs in, connects two sockets, plays a full match through the public contract (identical questions for both, live `match:score`, no answer leakage, timeout advance, result/XP) and checks the leaderboard — nothing is mocked. The admin phase (AC-06: add a question, see it served) runs only when `SMOKE_ADMIN_EMAIL` and `SMOKE_ADMIN_PASSWORD` are set; other knobs are `SMOKE_CATEGORY_ID` / `SMOKE_CATEGORY` and `SMOKE_TIMEOUT_MS`. Step ids in its output map to [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md) §5. Set `MATCH_QUESTION_MS_CAP` low on the server to make it fast. Load/robustness commands are in [`docs/OPERATIONS.md`](docs/OPERATIONS.md) §8.

Executed results (which suites were run, pass counts, triaged failures) are recorded in [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md), which is the record of what was actually run; this README describes the commands and what they cover.

---

## Architecture

### Repository layout

```
skillduels/
├─ package.json            npm workspaces (server, client) + convenience scripts
├─ docker-compose.yml      mongo service (default) + optional "full" profile
├─ .env.example            all environment variables with defaults
├─ docs/                   contract, API reference, security, gameplay, acceptance, ...
├─ scripts/smoke.mjs       end-to-end smoke test against a running server
├─ server/
│  ├─ src/
│  │  ├─ index.js          process entry: createServer → optional seed → listen → SIGINT/SIGTERM shutdown
│  │  ├─ server.js         createServer(): wires config, DB, services, Express app, Socket.IO (no listen)
│  │  ├─ app.js            createApp(): Helmet, CORS, JSON body limit, morgan, routers, static client
│  │  ├─ config/env.js     loads .env (root, then server/) and validates production settings
│  │  ├─ db/connect.js     Mongoose connection helpers
│  │  ├─ middleware/       auth.js (requireAuth, requireRole), validate.js, errorHandler.js
│  │  ├─ models/           User, Category, Question, Match, WeeklyScore (+ indexes, DTO methods)
│  │  ├─ routes/           health, auth, categories, leaderboard, profile, matches, badges, admin
│  │  ├─ services/         authService, leaderboardService, questionService, rankService,
│  │  │                    badgeService, bootstrapService (ADMIN_* env)
│  │  ├─ game/             socket.js (io.use auth + event handlers), matchmaking.js (queue + rooms),
│  │  │                    engine.js (match state machine + timers), scoring.js (pure rules),
│  │  │                    resultService.js (atomic finalisation, XP, badges, weekly), presence.js
│  │  └─ utils/            errors, asyncHandler, pagination, time, logger
│  ├─ seed/seed.js         idempotent seed runner (+ seed/data/*.json extras)
│  ├─ data/questions.json  question bank (3 categories × 15)
│  ├─ tests/               Jest suites + setup/testServer.js harness
│  ├─ test/                node --test suites (HTTP API, realtime)
│  └─ Dockerfile           multi-stage production image (build from repo root)
└─ client/
   ├─ vite.config.ts       dev proxy → :4000, Vitest config
   └─ src/
      ├─ main.tsx          providers: React Query, Theme, Auth, Socket, Toast, Router
      ├─ App.tsx           routes + guards (RedirectIfAuthed, RequireAuth, RequireAdmin)
      ├─ api/              fetch wrapper (Bearer token, error envelope) + typed endpoint functions
      ├─ lib/socket.ts     Socket.IO singleton (auth: { token }), typed events, clock offset
      ├─ lib/              time, validation, rank, results, storage helpers (pure, unit-tested)
      ├─ context/          Auth, Socket, Theme, Toast
      ├─ hooks/            useCountdown (server-deadline driven), useMatch (battle state), useDocumentTitle
      ├─ components/       ui primitives, layout shell, battle widgets
      ├─ pages/            Landing, auth/*, Dashboard, Categories, Lobby, Battle, Leaderboard,
      │                    History, MatchReview, Profile, admin/*, NotFound
      └─ styles/           tokens.css (light/dark design tokens), base, layout, components
```

### Client routes

| Path | Page | Guard |
|---|---|---|
| `/`, `/login`, `/register` | Landing, Login, Register | redirect to `/dashboard` when already signed in |
| `/dashboard` | XP, tier, badges, recent matches | signed in |
| `/play`, `/play/:categoryId` | Lobby ("Duel" in the nav): queue by category or any, create/join room | signed in |
| `/categories` | Category list with question counts | signed in |
| `/battle/:matchId` | Live match | signed in |
| `/leaderboard` | Global + "This week" tabs | signed in |
| `/history`, `/matches/:matchId` | Match history and post-match review | signed in |
| `/profile`, `/players/:userId` | Own / public profile | signed in |
| `/admin`, `/admin/categories`, `/admin/questions` | Admin panel | admin role (client guard is UX only; the server enforces) |

### Request flow

```
Browser (React)
  │  HTTP  Authorization: Bearer <jwt>          ───►  Express /api/*  ──► routes ──► services ──► Mongoose ──► MongoDB
  │  WebSocket  io(url, { auth: { token } })    ───►  Socket.IO io.use() verifies JWT ──► game/socket.js handlers
  │                                                     │
  │  ◄── match:state / match:score / match:finished ────┘  (engine.js emits to room match:<id>)
```

- **Authentication.** `POST /api/auth/register|login` return `{ token, user }`. The client stores the token in `localStorage` and sends it as a Bearer header on every request and as `auth.token` in the Socket.IO handshake. `requireAuth` verifies the signature and loads the user from the database on each request, so a role change takes effect without waiting for token expiry.
- **Authorization.** In `app.js` every `/api/*` router except `/api/health` and `/api/auth/register|login` is mounted behind `requireAuth`; `/api/admin/**` additionally has `requireRole('admin')`. Socket connections are rejected at `io.use()` with `connect_error: UNAUTHORIZED` when the token is missing or invalid; the server derives `userId` from the verified token and never trusts a user id in an event payload.
- **Validation and errors.** Request bodies are validated in route/middleware code; all failures use one envelope `{ error: { code, message, details? } }` (codes: `VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`, `INTERNAL_ERROR`). Socket acks use `{ ok: true, ... }` or `{ ok: false, error }`.

### Match lifecycle (server-authoritative)

```
queue:join / room:join
        │  pair two users → sample MATCH_QUESTION_COUNT active questions from the category
        │  snapshot them into the Match document (AC-01) → create in-memory "live" match + room
        ▼
   countdown (MATCH_COUNTDOWN_MS)        questionIndex = -1
        ▼
   question (question.timeLimitMs) ──► each player answers once (match:answer, persisted before ack)
        │        match:score → both players immediately (AC-02); ends early when both answered
        ▼
   reveal (MATCH_REVEAL_MS)              correctIndex + explanation now included; late answers → QUESTION_CLOSED (AC-03)
        │
        └── repeat for each question ──► finished
                                          atomic status transition active → finalizing → finished (exactly once)
                                          outcome, XP breakdown, badges, stats, weekly XP written → match:finished (AC-04)
```

Where the authority lives:

| Decision | Where | Why |
|---|---|---|
| Which questions a match contains | server, at creation, stored on `Match.questions` | both players must get the same set; later edits do not affect running matches |
| Whether an answer is correct and its points | server (`scoring.pointsFor`: 100 + up to 50 speed bonus) | `correctIndex` is never sent to players during the question phase |
| Phase deadlines and advancement | server `setTimeout` per phase; clients compute remaining time from `phaseEndsAt` minus a clock offset | a stalled client cannot block or desync the opponent |
| Finalisation, XP, rank, badges | server, `findOneAndUpdate` on status | a replayed `finish` cannot award XP twice |
| Leaderboard order | server query on a compound index | client only renders |

In-memory state (lost on restart): the matchmaking queue, open room codes, the live match map with its timers, and socket↔user presence. Persistent state: users, categories, questions, matches (including every accepted answer), weekly scores. On boot the server marks any match still `active` as `abandoned`, and matches left in `finalizing` (crash mid-result) are resumed idempotently at boot and by a periodic sweep so XP is never credited twice. The result is a single-process design; running two server instances would split the queue and rooms. See [`docs/REALTIME.md`](docs/REALTIME.md) and [`docs/GAMEPLAY.md`](docs/GAMEPLAY.md) for the full state machine and race-condition catalogue, and [`docs/OPERATIONS.md`](docs/OPERATIONS.md) for runtime topology, durability and the scaling path.

---

## API pointers

Full request/response shapes: [`docs/API.md`](docs/API.md) (reference with examples) and [`docs/CONTRACT.md`](docs/CONTRACT.md) (the agreed interface). Everything is under `/api`; IDs are ObjectId strings exposed as `id`; timestamps are epoch milliseconds; lists are wrapped in a named key and paginated with `?page=&limit=` → `{ ..., page, limit, total }`.

| Area | Method and path | Auth |
|---|---|---|
| Health | `GET /api/health` | public |
| Auth | `POST /api/auth/register` · `POST /api/auth/login` · `GET /api/auth/me` | public · public · token (rate-limited per IP: login 30 per 15 min, register 30 per hour; off in `NODE_ENV=test`) |
| Categories | `GET /api/categories` · `GET /api/categories/:id` | token (active categories only, with `questionCount`) |
| Leaderboard | `GET /api/leaderboard/global` · `GET /api/leaderboard/weekly` | token (includes `me` entry) |
| Profile | `GET /api/profile` · `GET /api/profile/history` · `GET /api/profile/:userId` | token |
| Matches | `GET /api/matches/:matchId` | token; participants or admin; `review` with answers only once finished/abandoned |
| Badges | `GET /api/badges` | token (catalog) |
| Admin: categories | `GET/POST /api/admin/categories` · `PUT/DELETE /api/admin/categories/:id` | admin |
| Admin: questions | `GET/POST /api/admin/questions` · `POST /api/admin/questions/bulk` · `GET/PUT/DELETE /api/admin/questions/:id` | admin (includes `correctIndex`) |
| Admin: users/stats | `GET /api/admin/users` · `PATCH /api/admin/users/:id/role` · `GET /api/admin/stats` | admin |

Socket.IO (default namespace, path `/socket.io`, same port; handshake `auth: { token }`):

| Direction | Events |
|---|---|
| client → server (all with ack) | `queue:join` `queue:leave` `room:create` `room:join` `room:cancel` `match:join` `match:answer` `match:leave` `ping:time` |
| server → client | `session:ready` `queue:status` `room:status` `match:state` `match:score` `match:presence` `match:finished` `error` |

Quick manual check with curl:

```bash
TOKEN=$(curl -s -X POST localhost:4000/api/auth/login -H 'content-type: application/json' \
  -d '{"email":"ada@skillduels.local","password":"Player123!"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
curl -s localhost:4000/api/leaderboard/global -H "Authorization: Bearer $TOKEN" | head -c 400
```

---

## Security notes and known limitations

What is in place:

- Passwords hashed with bcrypt (cost 10); `passwordHash` is `select: false` and never serialised.
- JWT HS256 with `JWT_SECRET`; production start-up fails on the default or any secret shorter than 32 characters. Tokens verified on every HTTP request and at Socket.IO handshake; the user is re-read from the database so demotions apply immediately.
- Every `/api` route except health, register and login requires a token; all admin routes require the `admin` role at the server. Registration accepts only `username`, `email`, `password` — `role`, `xp`, `badges` cannot be set by clients.
- `correctIndex` is excluded from player-facing payloads until the reveal phase; match review with answers is only returned once a match is finished or abandoned, never while active; `GET /api/matches/:id` is restricted to participants and admins.
- Helmet security headers, CORS restricted to `CLIENT_ORIGIN`, 200 kB JSON body limit, 64 kB Socket.IO payload limit, rate limits on login (30 / 15 min / IP) and register (30 / hour / IP), one answer per `(match, user, question)` enforced with an atomic update, exactly-once finalisation.
- `.env*` git-ignored; `.env.example` contains placeholders and development defaults only.

What you should know before using this beyond local development (the independent audit with file references is in [`docs/SECURITY.md`](docs/SECURITY.md)):

| # | Limitation | Mitigation |
|---|---|---|
| 1 | **Outside production the seed creates accounts with fixed, publicly known passwords** (`Admin123!` for the admin unless `ADMIN_PASSWORD` is set; `Player123!` for three demo players). In production it requires `ADMIN_EMAIL`/`ADMIN_PASSWORD` and skips the demo players, but a staging box running with `NODE_ENV=development` gets the public credentials. | Set `ADMIN_*` before seeding anywhere shared; delete or re-password the demo players; never expose a non-production seeded database to the internet. |
| 2 | **No refresh token and no server-side logout.** A token is valid until `JWT_EXPIRES_IN` (default 1 day) even after "logging out" (the client only deletes it from `localStorage`). | Set a shorter `JWT_EXPIRES_IN` (e.g. `1h`) outside local development; rotate `JWT_SECRET` to invalidate all tokens. |
| 3 | **Token stored in `localStorage`.** Any XSS would expose it. Helmet's CSP is only applied when `SERVE_CLIENT=true`. | Keep dependencies updated; review `client/index.html`/inline scripts; consider httpOnly cookies + CSRF protection for production. |
| 4 | **In-memory game state.** Queue, rooms and live matches live in one Node process; a restart abandons active matches without awarding XP and a second instance would not share state. | Single instance only; drain before restarting. Production path is described in [`docs/OPERATIONS.md`](docs/OPERATIONS.md) §6–7 and [`docs/REALTIME.md`](docs/REALTIME.md). |
| 5 | **Rate limiting is per process and IP-based.** With `TRUST_PROXY` unset, every request behind a reverse proxy appears to come from the proxy's IP and shares one limit; with it set wrongly (no proxy, or too many hops) clients can spoof `X-Forwarded-For` and dodge the limit. | Set `TRUST_PROXY` to exactly your proxy hop count; put a gateway rate limiter in front for production. |
| 6 | **No email verification, password reset or account lockout.** Registration is open to anyone who can reach the API. | Acceptable for a classroom prototype; add before public exposure. |
| 7 | **The compose `full` profile ships local-demo defaults in `docker-compose.yml`**: a public 47-character `JWT_SECRET` and the admin `admin@skillduels.local` / `Admin123!`. They pass the production guards, so a container started without overrides runs in production mode with publicly known credentials. | Set `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` in the root `.env` or on the command line before `docker compose --profile full up` — see [Compose `full` profile](#compose-full-profile-database--app-in-containers). Never expose the unmodified profile. |
| 8 | **Admin bootstrap syncs the password** of an existing *admin* whose email matches `ADMIN_EMAIL` to `ADMIN_PASSWORD` on every start. | Intentional for recovery; change that admin's password by changing the env value — any other change is reverted on the next restart. |
| 9 | **Socket.IO also accepts the token as a `?token=` query parameter** (fallback to `auth.token` and the `Authorization` header). Query strings can end up in proxy or access logs. | The bundled client uses `auth.token` only. Avoid the query form, or strip it at the proxy. |

---

## Running the built client from Express

For a single-origin deployment (no separate static host):

```bash
npm run build                               # → client/dist
SERVE_CLIENT=true CLIENT_ORIGIN=http://localhost:4000 npm start
# open http://localhost:4000
```

With `SERVE_CLIENT=true` Express serves `client/dist` with a history-API fallback (any non-`/api`, non-`/socket.io` GET returns `index.html`) and enables a Content-Security-Policy. If `client/dist` is missing the server logs a warning and keeps running API-only. With `NODE_ENV=production` you must also provide a `JWT_SECRET` of at least 32 characters.

### Docker image

`server/Dockerfile` is a multi-stage build (install workspaces → build the client → production-only server image, `node:20-alpine`, runs as `node`, `NODE_ENV=production`, `SERVE_CLIENT=true`, port 4000). Build it from the **repository root**:

```bash
docker build -f server/Dockerfile -t skillduels .
docker run --rm -p 4000:4000 \
  -e MONGO_URI=mongodb://host.docker.internal:27017/skillduels \
  -e JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")" \
  -e CLIENT_ORIGIN=http://localhost:4000 \
  skillduels
```

### Compose `full` profile (database + app in containers)

```bash
docker compose --profile full up --build -d
# open http://localhost:4000 and log in with the admin credentials (defaults below)
```

The `app` service runs the image above with `NODE_ENV=production` and ships local-demo defaults that satisfy the production guards: a 47-character throwaway `JWT_SECRET`, `JWT_EXPIRES_IN=1d`, `ADMIN_EMAIL=admin@skillduels.local` / `ADMIN_PASSWORD=Admin123!` / `ADMIN_USERNAME=admin`, `SEED_ON_START=true` (question bank only — demo players are never created in production), `CLIENT_ORIGIN=http://localhost:4000`, `TRUST_PROXY=0`. Every one of them is a `${VAR:-default}` and can be overridden.

**How overrides reach the container.** Compose substitutes `${VAR:-default}` from your shell first, then from a `.env` file in the repository root. That is the same `.env` the quick start creates from `.env.example`, so once it exists its values win over the compose defaults:

- `JWT_SECRET=dev-secret-change-me` from the template is rejected by the production guard → the `app` container exits (`docker compose logs app`).
- `SEED_ON_START=false` from the template → the database stays empty.

So when a root `.env` exists, either set a 32+ character `JWT_SECRET` and `SEED_ON_START=true` in it, or pass them on the command line for this run:

```bash
JWT_SECRET="$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")" \
SEED_ON_START=true ADMIN_PASSWORD='<strong password>' docker compose --profile full up --build -d
```

Variables not mentioned in `docker-compose.yml` (for example `NODE_ENV` or `PORT` from `.env`) are **not** forwarded to the container; the host `.env` only matters through the `${...}` substitutions listed above.

To add the demo players as well, seed from the host against the published database — `MONGO_URI=mongodb://localhost:27017/skillduels npm run seed` (without `NODE_ENV=production`, so the demo accounts are created; see [Seeding](#seeding-and-admin-bootstrap) for the credentials and the warning that goes with them).

The `full` profile is a convenience for local end-to-end checks, not a hardened deployment.

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Fatal: server failed to start` … `MongoDB is not reachable` | Nothing listening on `MONGO_URI`. `npm run db:up`, or start `mongod`, or fix the URI. `docker compose ps` shows the container state; the healthcheck can take ~10 s. |
| `JWT_SECRET must be set to a strong value (>= 32 characters) when NODE_ENV=production` | You started with `NODE_ENV=production` and the default or a short secret. Set a real `JWT_SECRET` of 32+ characters. With the compose `full` profile this usually means the root `.env` still has the template value `dev-secret-change-me`, which compose substitutes into the container — change it there or pass `JWT_SECRET=...` on the command line. |
| Compose `app` container is up but the database is empty | A root `.env` with `SEED_ON_START=false` overrides the compose default of `true`; set it to `true` (or pass `SEED_ON_START=true`) and recreate the container, or seed from the host (see [Compose `full` profile](#compose-full-profile-database--app-in-containers)). In production the seed also requires `ADMIN_EMAIL`/`ADMIN_PASSWORD` — compose supplies defaults. |
| Browser shows the app but every request fails with `Cannot reach the server` | Server not running on 4000, or `VITE_DEV_PROXY_TARGET` points elsewhere. Check `curl localhost:4000/api/health` and `client/.env`. |
| `connect_error: UNAUTHORIZED` in the console / stuck "connecting" | Token missing or expired. Log out and in again. If you changed `JWT_SECRET`, all existing tokens are invalid. |
| CORS error in the browser | Only happens when the client is served from an origin other than the proxy or Express. Add that origin to `CLIENT_ORIGIN` (comma-separated). |
| `EADDRINUSE :::4000` or Vite picks 5174 | Something else uses the port. Change `PORT` (and `VITE_DEV_PROXY_TARGET`) or stop the other process. Vite falls back to the next free port automatically; the server does not. |
| `Find match` waits forever | A second player must queue in the **same** category (or either side chooses "any"). Two tabs in the same browser are the same user — use a private window. `GET /api/admin/stats` shows `queueSize`. |
| `NO_QUESTIONS` when queuing | The category has no active questions. Seed, or add questions in `/admin/questions`. |
| `npm test` hangs on first run | `mongodb-memory-server` is downloading a MongoDB binary. Wait, or set `MONGO_URI_TEST` to a disposable database. |
| `npm install` warns about workspaces | Use npm ≥ 7 (Node 18+). Delete `node_modules` and `package-lock.json` only as a last resort. |
| Changes to `.env` have no effect | Env files are read at start-up; restart the server (nodemon watches `src`, `seed` and `data`, not `.env`). |

---

## Documentation index

| File | Contents |
|---|---|
| [`docs/CONTRACT.md`](docs/CONTRACT.md) | Agreed HTTP + Socket.IO interface, entity shapes, XP rules, env vars, seed contract |
| [`docs/API.md`](docs/API.md) | Endpoint-by-endpoint reference with curl examples and an admin workflow |
| [`docs/REALTIME.md`](docs/REALTIME.md) | Match phase state machine, event lifecycle diagrams, realtime audit |
| [`docs/GAMEPLAY.md`](docs/GAMEPLAY.md) | Scoring, outcome, XP/tier, weekly, streak and badge rules with worked examples |
| [`docs/CONTENT.md`](docs/CONTENT.md) | Question-bank format, categories, authoring rules, how to add content |
| [`docs/DATABASE.md`](docs/DATABASE.md) | Collections, indexes and data-model notes |
| [`docs/OPERATIONS.md`](docs/OPERATIONS.md) | Runtime topology, game loop, durability, shutdown/restart, scaling limits, smoke/load commands |
| [`docs/ADMIN.md`](docs/ADMIN.md) | Admin workflow audit: category/question CRUD, moderation scope, seed and bootstrap checks |
| [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md) | Test strategy and the end-to-end smoke test (`scripts/smoke.mjs`) |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Security design checklist and audit findings with file references |
| [`docs/ACCESSIBILITY.md`](docs/ACCESSIBILITY.md) | Accessibility/UX audit and required patterns |
| [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md) | Requirement-by-requirement verification matrix (the source of truth for "done") |
| [`docs/DEMO.md`](docs/DEMO.md) | Demo video (`docs/demo-assets/skillduels-demo.mp4`, 120.5 s): timecoded shot list, presenter script, recording method, verification, re-recording steps |
| [`docs/DELIVERY.md`](docs/DELIVERY.md) | Package inventory, caveats, licensing |
| [`server/README.md`](server/README.md), [`client/README.md`](client/README.md) | Package-level notes |

Other files may be added to `docs/` (for example `ARCHITECTURE.md`); `ls docs/` is authoritative.

License: not specified (all rights reserved by the project owner); see `docs/DELIVERY.md` §5.
