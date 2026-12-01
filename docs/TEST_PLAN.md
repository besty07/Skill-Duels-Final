# SkillDuels — Test Plan & Strategy

**Scope:** the test strategy for SkillDuels and the end-to-end smoke run (`scripts/smoke.mjs`).
**Inputs:** `SkillDuels_AI_Code_Agent_Spec.pdf` (FR/NFR/AC ids used throughout), `docs/CONTRACT.md` v1.0 (the interface every automated test drives), `docs/SECURITY.md` Part 1 (security design checklist).
**Related documents:** `docs/ACCEPTANCE.md` (per-AC verification matrix), `docs/SECURITY.md` (audit), `docs/ACCESSIBILITY.md`, `docs/DEMO.md` (browser walkthrough), `docs/API.md`, `docs/REALTIME.md`.

The plan answers three questions: *what* must be proven (§2), *where* each proof lives (§3–§4), and *how* the end-to-end smoke run is executed and judged (§5). Everything claimed as "verified" below has been executed in this repository; the raw results are in §8.

---

## 1. Scope and principles

- **In scope:** the Must-priority functional requirements FR-01…FR-06, FR-08, FR-09 and all six acceptance criteria AC-01…AC-06; the Should-priority FR-07 and FR-10 where the implementation already exposes them; NFR-01, NFR-03, NFR-04 (observable through the API); NFR-02, NFR-05…NFR-08 through targeted manual / static checks.
- **Out of scope for automation:** visual design quality, the demo video, browser-matrix screenshots, load beyond a handful of concurrent matches (see §7 risks).
- **Principles**
  1. *Test against the contract, judge against the spec.* Automated tests call the routes and socket events documented in `docs/CONTRACT.md`; every assertion is tagged with the FR/NFR/AC it proves. A contract/implementation divergence is a defect in one of the two, never silently absorbed by a test.
  2. *Server is authoritative; the client is a view.* Game rules (timer, scoring, XP, finalisation) are proven at the server boundary. Client tests prove rendering and state handling against recorded payload shapes, not game logic.
  3. *No fictitious results.* A step either observed the behaviour or it reports FAIL/WARN/SKIP with the reason. No test "passes by default" when a server does not answer.
  4. *Isolation by construction.* Every automated run creates its own accounts (`sm_a_*`, `sm_b_*`, `sm_c_*` for the smoke run; `user<N>_*` in the server suites) and never needs an existing player. Admin credentials are optional and only unlock AC-06.
  5. *Fast feedback first.* Unit → integration → component → E2E smoke → manual. Each layer runs in isolation and does not require the layer above.

## 2. Requirement traceability

| Requirement | What must be observable | Proven by (layer → location) | Smoke step |
|---|---|---|---|
| FR-01 register / login | 201 + token on register, 200 + token on login, 409 duplicate, 401 wrong password | API integration (`server/test/api.test.js`), client auth form tests, smoke | 02, 02b, 03, 03b |
| FR-02 XP + rank on profile | `/api/auth/me` exposes `xp`, `rank.tier`, `rank.position`; both change after a match and equal `result.players[].xpAfter` / `tierAfter` | API integration, smoke | 04b, 10 |
| FR-03 two-player matches | two sockets paired into one `matchId` (queue or private room); both get `match:finished` with an identical `result` | realtime acceptance (`server/test/realtime.test.js`), Jest `core.flow`, smoke | 07, 09 |
| FR-04 per-question countdown | `question.timeLimitMs` / `phaseEndsAt` in `match:state`; server closes the question itself; late answer → `QUESTION_CLOSED` | realtime acceptance, smoke; client `useCountdown`/`battle-timer` tests for rendering | 08e |
| FR-05 live score for both | `match:score` reaches the *opponent* immediately after an answer, carrying `players[].score`/`answeredCurrent` | realtime acceptance, smoke | 08d |
| FR-06 global leaderboard by XP | `/api/leaderboard/global` entries sorted `xp` desc with positions; new players appear with the XP shown on their profile | API integration, smoke | 11 |
| FR-07 weekly rankings (Should) | `/api/leaderboard/weekly` credits `xpEarned` from the match that just finished | smoke (soft), API integration | 12 |
| FR-08 skill categories | `/api/categories` lists active categories with `questionCount`; a match is scoped to the chosen category | API integration, smoke | 05 |
| FR-09 admin panel: categories + questions | `POST /api/admin/categories`, `POST /api/admin/questions` for admin; 403 for players; new content immediately playable | API integration (admin suite), smoke (optional phase) | 13 |
| FR-10 badges / bonus (Should) | `badges[]` on profile after first match; `xpBreakdown` in result | smoke (soft), Jest `core.flow` | 10b |
| NFR-01 no noticeable delay | opponent-side `match:score` latency and reveal latency measured; FAIL above `SMOKE_NOTICEABLE_DELAY_MS` (default 1000 ms) | smoke | 08d, 08f |
| NFR-02 scalability | indexes on `users.xp`, `matches.playerIds`, pagination on lists | `docs/DATABASE.md` review, API integration (pagination) | — |
| NFR-03 auth + RBAC everywhere | 401 on every protected route and on the socket without a token; 403 for non-admin on `/api/admin/**`; 403 for non-participant on `/api/matches/:id`; `session:ready.userId` derived from the JWT | security audit (`docs/SECURITY.md`), API integration, smoke | 04, 05b, 06, 06b, 09b, 11b, 13 |
| NFR-04 persistence | answers persisted before ack; finished match readable via `GET /api/matches/:id` with `review`; `reveal.answers` echoes what was sent | realtime acceptance, smoke | 08c, 09b |
| NFR-05 usability feedback | toasts, disabled states, loading indicators | client component tests (`client/src/__tests__`), manual walkthrough (`docs/DEMO.md`) | — |
| NFR-06 compatibility | current desktop browsers, tablet width | manual matrix (§6) | — |
| NFR-07 accessibility | keyboard reachability, labels | `docs/ACCESSIBILITY.md`, client tests on `aria-*`, manual (§6) | — |
| NFR-08 maintainability | lint, consistent structure, documented env | `npm run lint`, README/`.env.example` review | — |
| AC-01 same question set | per question: identical `text` and `options` for both players | realtime acceptance, smoke | 08a |
| AC-02 score reflected for the opponent | `match:score` with A marked `answeredCurrent` arrives at B before B answers | realtime acceptance, smoke | 08d |
| AC-03 countdown closes the question | nobody answers → `reveal` arrives at ≈ `timeLimitMs`; late answer rejected | realtime acceptance, smoke | 08e |
| AC-04 XP + rank updated | profile XP equals `result.xpAfter`; `stats.matchesPlayed` incremented | smoke, Jest `core.flow` | 10 |
| AC-05 leaderboard ordered by XP | sorted desc, positions contiguous, `me.position` consistent | smoke, API integration | 11 |
| AC-06 admin question available to next match | category created + N questions → next match in it serves exactly those N | smoke (admin phase), API integration | 13 |

Security controls from `docs/SECURITY.md` that the smoke run also probes: A1 (§1.8, no `correctIndex` in open-question payloads → step 08b), S1 (§1.5, socket identity derived from the JWT → 06b), I1 (§1.9, one answer per question, duplicate is a no-op → 08f).

## 3. Test layers

| Layer | Tooling | Location | Needs |
|---|---|---|---|
| Server unit | Jest | `server/tests/scoring.unit.test.js` | nothing |
| Server integration (HTTP) | node:test + supertest + `mongodb-memory-server` | `server/test/api.test.js` | cached `mongod` binary |
| Server realtime acceptance | node:test + `socket.io-client` + `mongodb-memory-server` | `server/test/realtime.test.js` | same |
| Server core flow | Jest + harness `server/tests/setup/testServer.js` | `server/tests/core.flow.test.js` | same |
| Client unit / component | Vitest + Testing Library + jsdom | `client/src/__tests__/**` (20 files) | nothing |
| **End-to-end smoke** | plain Node 18.17+ (`fetch`) + `socket.io-client`, black-box over the network | `scripts/smoke.mjs` | a running server + seeded categories |
| Acceptance matrix / browser walkthrough | manual + probes | `docs/ACCEPTANCE.md`, `docs/DEMO.md` | running stack |
| Security audit | static review + probes | `docs/SECURITY.md` | code |

Commands (from the repo root):

```bash
npm test                 # server: Jest suites + node:test suites (both boot an in-memory MongoDB)
npm run test:client      # client: Vitest
npm run lint
node scripts/smoke.mjs   # E2E smoke against SMOKE_API_URL (default http://localhost:4000)
```

## 4. Environments and test data

| Environment | How | Used by |
|---|---|---|
| Ephemeral (in-process) | `mongodb-memory-server` boots a real `mongod` 7.0.x; the server is created with `createServer()` on port 0 | server suites |
| Local dev | `docker compose up -d mongo` (or any `MONGO_URI`), `npm run seed`, `npm run dev` | smoke, manual, demo |
| CI | same as local dev inside the job (service container or memory server), then `node scripts/smoke.mjs` | smoke |

**Seed data** (`npm run seed`, idempotent): admin `admin@skillduels.local / Admin123!`, three demo players, categories Technical / Aptitude / Logical Reasoning with ≥ 15 questions each. The smoke run only requires *one* category with ≥ 1 active question; everything else it creates itself.

**Rate limits:** `/api/auth/*` allows 100 requests per 15 min per IP outside `NODE_ENV=test`. One smoke run spends ~9 auth calls (3 registers, 1 duplicate, 3 logins, 1 wrong password, optional admin login), so ≥ 10 consecutive runs from one IP within 15 minutes will start to hit `429 RATE_LIMITED` on step 02.

**Match timing:** the server owns the clock. With contract defaults (countdown 3 s, reveal 3 s, 7 questions, `timeLimitMs` 15–30 s on seeded questions) one smoke match takes 40–60 s, of which one full `timeLimitMs` is the deliberate AC-03 wait. For a fast pipeline start the server with `MATCH_QUESTION_COUNT=3 MATCH_COUNTDOWN_MS=500 MATCH_REVEAL_MS=500` (seeded questions keep their own `timeLimitMs`; the admin-phase questions use `SMOKE_AC06_TIME_LIMIT_MS`, default 5000).

## 5. End-to-end smoke (`scripts/smoke.mjs`)

### 5.1 Purpose

A single command that proves the *whole* Must-scope works together on a deployed instance — the thing a reviewer would otherwise do by hand with two browsers. It is deliberately black-box: no imports from `server/`, no database access, no admin unless explicitly provided.

### 5.2 Running it

```bash
# default: http://localhost:4000, private-room pairing, no admin phase
node scripts/smoke.mjs

# typical local run with the AC-06 admin phase (seed credentials)
SMOKE_API_URL=http://localhost:4000 \
SMOKE_ADMIN_EMAIL=admin@skillduels.local SMOKE_ADMIN_PASSWORD='Admin123!' \
SMOKE_REPORT=./smoke-report.json node scripts/smoke.mjs

node scripts/smoke.mjs --help             # every knob
node scripts/smoke.mjs --print-contract   # the exact routes / events / thresholds it will use
```

Dependency: `socket.io-client`, resolved from `node_modules` at the repo root, `server/` or `client/` (it is a `server` devDependency and a `client` dependency, so `npm install` at the root is enough). Node ≥ 18.17 for global `fetch`.

### 5.3 What it does and how it judges

The run is a fixed sequence of steps; each prints `PASS`, `FAIL`, `WARN` (heuristic or Should-priority check), or `SKIP` (feature not enabled for this run) with a one-line evidence string and duration.

| Step | Check | Verdict rule |
|---|---|---|
| 00 | `socket.io-client` resolvable | fatal if missing |
| 01 | `GET /api/health` 200 and `db: connected` | fatal |
| 02 / 02b | register A and B → 201 + token; re-register A → 409 | fatal / FAIL |
| 03 / 03b | login A and B → token; wrong password → 401 | fatal / FAIL |
| 04 | `/api/auth/me` without and with a tampered token → 401 | FAIL |
| 04b | both profiles expose numeric `xp` and `rank`; ids distinct | fatal |
| 05 / 05b | categories listed; one with questions chosen (`SMOKE_CATEGORY[_ID]` or first playable); 401 without token | fatal / FAIL |
| 06 | socket without token → `connect_error "UNAUTHORIZED"` | FAIL |
| 06b | both sockets connect; `session:ready.userId` equals each account id; no `activeMatchId` | fatal |
| 07 | pairing via `room:create`/`room:join` (default) or `queue:join`; first `match:state` has the same `matchId` and exactly `{A, B}` as roster; the match is played to `match:finished` | fatal |
| 08a | every question identical (`text`, `options`) for A and B; count equals `questionCount` | FAIL |
| 08b | no `correctIndex`/`isCorrect`/`explanation`… anywhere in a `phase: question` payload (excluding `myAnswer`); `correctIndex` only in `reveal` | FAIL |
| 08c | all answers acked `{accepted: true}`; `reveal.answers` echo the submitted `optionIndex` | FAIL |
| 08d | after A answers, B receives `match:score` with A `answeredCurrent: true` within `SMOKE_SCORE_SYNC_TIMEOUT_MS`; slowest ≤ `SMOKE_NOTICEABLE_DELAY_MS`; score equals A's ack | FAIL |
| 08e | on question `SMOKE_TIMER_QUESTION` (default the first) nobody answers: `reveal` must arrive within `[0.8 × timeLimitMs, timeLimitMs + grace]`; a late answer must be rejected (`QUESTION_CLOSED`) | FAIL (SKIP when `none`) |
| 08f | when both answered, reveal arrives ≤ `SMOKE_NOTICEABLE_DELAY_MS`; a duplicate answer acks `accepted:false, duplicate:true` | FAIL |
| 09 | identical `result` for A and B; `endReason: completed`; `xpAfter − xpBefore = xpEarned`; `winnerId`/`draw` consistent with scores | FAIL |
| 09b | `GET /api/matches/:id` → `status: finished`, both players, `review.length = questions`; anonymous → 401; third account C → 403 | FAIL |
| 10 | profile `xp` increased for both and equals `result.xpAfter`; `rank.tier = tierAfter`; `stats.matchesPlayed ≥ 1` | FAIL |
| 10b | A has at least one badge (`first_match`) | WARN |
| 11 / 11b | `/api/leaderboard/global?limit=100` sorted `xp` desc, positions contiguous, A and B present with their profile XP, relative order right, `me.position` consistent; 401 without token | FAIL / WARN |
| 12 | `/api/leaderboard/weekly` lists A and B with `xpEarned ≥` this match's `xpEarned` | WARN |
| 13 | **admin phase** (only with `SMOKE_ADMIN_*`): player `POST /api/admin/questions` → 403; admin creates a category and `SMOKE_AC06_QUESTIONS` questions (201, admin view includes `correctIndex`); players see the category with the right `questionCount`; a second A-vs-B match in that category serves exactly those questions | FAIL (SKIP without credentials) |

Exit code `0` = no FAIL (WARN/SKIP allowed); `1` = at least one FAIL; `2` = aborted at a fatal step (or by the watchdog at `2 × SMOKE_MATCH_TIMEOUT_MS + 2 min`). `SMOKE_REPORT=<file>` writes every observation (per-question timings, payload excerpts, players, result) as JSON; `SMOKE_VERBOSE=1` logs every HTTP call and socket event, including events the script does not recognise.

### 5.4 Isolation, residue, repeatability

- Accounts: `sm_a_<suffix>`, `sm_b_<suffix>` (players) and `sm_c_<suffix>` (used once for the non-participant 403 probe), suffix = base-36 timestamp + 4 hex chars → unique per run, within the 3–20 char username rule.
- Private-room pairing (default) makes the pairing deterministic even on a shared server with other players queued. `SMOKE_MATCH_MODE=queue` exercises public matchmaking instead; the roster check (exactly `{A, B}`) still fails loudly if a stranger is paired in.
- Residue: 3 users, 1 match (2 with the admin phase) plus 1 category and N questions (admin phase) remain. The script deletes nothing (no admin by default, and deleting would hide evidence). On a shared dev database run `npm run seed:reset -w server` when the residue matters; in CI the database is ephemeral.
- Repeatability: every threshold is an env var; the run is deterministic except for which seeded questions the server samples (and therefore whether A or B wins — the verdict does not depend on it).

### 5.5 Contract drift

Route and event names default to `docs/CONTRACT.md` v1.0 and are individually overridable (`SMOKE_ROUTE_*`, `SMOKE_EV_*`). If the server stops acknowledging `match:answer` *and* produces no `match:score`, step 07 aborts within one score-sync timeout with an explicit "event name / payload mismatch" message instead of waiting for the match to time out. Unknown events are logged with `SMOKE_VERBOSE=1`.

### 5.6 CI usage (reference)

```yaml
# excerpt — job runs after `npm test`; MongoDB from a service container
- run: npm ci
- run: npm run seed            # needs MONGO_URI pointing at the service container
- run: npm start &             # PORT=4000
- run: npx wait-on http://localhost:4000/api/health
- run: >
    SMOKE_API_URL=http://localhost:4000
    SMOKE_ADMIN_EMAIL=admin@skillduels.local SMOKE_ADMIN_PASSWORD='Admin123!'
    SMOKE_REPORT=smoke-report.json node scripts/smoke.mjs
- uses: actions/upload-artifact@v4
  with: { name: smoke-report, path: smoke-report.json }
```

Shorten the run with `MATCH_QUESTION_COUNT=3 MATCH_COUNTDOWN_MS=500 MATCH_REVEAL_MS=500` on the server if pipeline time matters; keep the AC-03 wait (it is the point of step 08e).

## 6. Manual checks (not automated)

| Area | Procedure | Pass criterion |
|---|---|---|
| Two-browser walkthrough | `docs/DEMO.md`: register A in browser 1, B in a private window, find a match in the same category | both see the same question, the opponent's score moves without refresh, timer hits zero and advances, result screen shows XP delta, leaderboard reorders |
| Reconnect (NFR-04) | during a match reload B's tab | `session:ready.activeMatchId` set, `match:state` restores the current question, B's earlier answers kept; A sees `match:presence` toggles |
| Forfeit | B clicks *Leave* | A receives `match:finished` with `endReason: forfeit`; B still gets participation XP |
| Browser matrix (NFR-06) | latest Chrome, Firefox, Edge, Safari at 1280 px and 820 px (tablet) widths | layout usable, no horizontal scroll, timer and score bar visible |
| Keyboard / labels (NFR-07) | tab through register, lobby, battle (answer with keyboard), result; screen-reader labels on buttons | every interactive control reachable and announced; checklist in `docs/ACCESSIBILITY.md` |
| Admin panel (FR-09) | add a category and a question from the UI, then start a match in it | AC-06 as in smoke step 13 but through the browser |

## 7. Risks, gaps and known limitations

- **Server restart mid-match** marks matches `abandoned` without XP (documented prototype limitation in `docs/CONTRACT.md` §3.5.7). Not covered by automation; call out in the demo.
- **Load / NFR-02** is only argued structurally (indexes, pagination, in-memory engine). A soak with ≥ 50 concurrent matches has not been run.
- **Clock skew:** the smoke run measures latency with its own clock; if the client host and server are far apart the AC-02/NFR-01 numbers include network RTT — that is intended (it is what a player experiences).
- **Weekly rankings** crossing an ISO-week boundary during a run would make step 12 WARN; acceptable for a Should-priority check.
- **Admin phase residue** (category + questions) is visible to real players on a shared dev database; run it only where that is acceptable or reseed.
- **Client UI is not driven by the smoke script.** UI correctness is covered by Vitest component tests and the manual walkthrough; a browser-level E2E (Playwright) is the natural next layer once the page set is complete.

## 8. Executed results (this repository, 2026-10-06)

Executed against the **real server** (`server/src/index.js`, repository state of 2026-10-06) started with `SEED_ON_START=true` on an in-memory MongoDB (`mongodb-memory-server`, `mongod` 7.0.14), port 4123 — not a mock. Console output and `SMOKE_REPORT` JSON were captured for every run; the figures below are copied from them unchanged.

| Run | Mode | Admin phase | Result | Wall time | Notable measurements |
|---|---|---|---|---|---|
| 1 | room | off | 26 PASS, 0 WARN, 0 FAIL, 1 SKIP (13) | 55.4 s | 7/7 identical questions; opponent `match:score` ≤ 9 ms; AC-03 reveal 30 002 ms after a 30 000 ms unanswered question, late answer → `QUESTION_CLOSED`; draw 150–150, +60 XP each; profile XP = `result.xpAfter`; leaderboard sorted, A #4 / B #5 |
| 2 | queue | on | 27 PASS, 0 WARN, 0 FAIL, 0 SKIP | 52.9 s | pairing skew 3 ms; AC-03 15 002 ms vs 15 000 ms limit; duplicate answer `accepted:false, duplicate:true`; weekly 2026-W41 credited 70 XP each; AC-06: 3 admin questions, second match served exactly those 3 |
| 3 (final script) | room | on | 27 PASS, 0 WARN, 0 FAIL, 0 SKIP | 58.3 s | A win 300–150, +90 / +45 XP, badges `first_match, first_win`; `GET /api/matches/:id` → 7 reviewed questions, anonymous 401, non-participant 403; leaderboard A #6 / B #11 |

Negative runs (expected failures, to prove the script does not pass vacuously): server down → step 01 FAIL, exit 2 in 0.1 s; wrong `SMOKE_EV_ANSWER` → step 07 FAIL with "neither acknowledged nor followed by a match:score push", exit 2 in 14 s.

No defect was found in the contract-covered paths during these runs.
