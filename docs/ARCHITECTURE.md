# SkillDuels — Independent Architecture & Integration Review

**Scope:** independent architecture/code review. Read-only review; no application code was modified.
**Tree reviewed:** the repository root as of 2026-10-06 13:05 PDT (169 files; the code was still being patched while this review ran — every claim below was re-verified against the tree at that time, and findings that were fixed mid-review are listed in §7 rather than §5). Line numbers refer to `server/src/game/engine.js` @ 13:02:07 and `server/src/server.js` @ 13:02:07; other files are unchanged since 12:52.
**Spec:** `SkillDuels_AI_Code_Agent_Spec.pdf` (FR-01…FR-10, NFR-01…NFR-08, AC-01…AC-06). Agreed interface: `docs/CONTRACT.md` v1.1.

---

## 1. Verdict in one paragraph

The system is built the way the spec demands: a **single authoritative server** (Express + Socket.IO + Mongoose) owns identity, matchmaking, the match state machine, timers, scoring, XP/rank and persistence; the React client is a renderer that sends intents and displays server-stamped state. Every requirement in the spec is implemented and the acceptance criteria are reproducible end to end (§4, §8). After the first wave of findings was absorbed (match-creation race, finalisation loop, answer-write verification, stale user snapshots, query-string tokens, JWT algorithm pinning, port drift — all verified fixed, §7), the remaining defects are **integration seams**, chiefly on the client's "active match" lifecycle and on the server's "result could not be computed yet" path. None blocks the demo; the top two should be fixed before anyone relies on reconnect/finish edge cases.

---

## 2. As-built request/event flow

### 2.1 Topology

```
Browser (React 18 + Vite, TS)                        Node 20 (single process)                     MongoDB
┌──────────────────────────────┐   HTTPS /api/*     ┌──────────────────────────────────────┐    ┌─────────────┐
│ AuthContext ── api/http.ts ──┼───────────────────▶│ app.js: helmet, cors(CLIENT_ORIGIN),  │    │ users       │
│   Bearer <JWT> on every call │   JSON envelope    │  express.json 200kb, rate-limit       │───▶│ categories  │
│ React Query caches           │◀───────────────────┤  /api/auth  (public: register/login)  │    │ questions   │
│                              │                    │  /api/{categories,leaderboard,profile,│    │ matches     │
│ SocketContext ── lib/socket  │   WS /socket.io    │   matches,badges}  ← requireAuth      │    │ weeklyscores│
│   io(url,{auth:{token}})     │◀══════════════════▶│  /api/admin ← requireAuth+role admin  │    └─────────────┘
│   session:ready/queue/room   │   acks {ok,...}    │ socket.js: io.use(JWT) → user:<id> room│          ▲
│ useMatch ── match:* events   │                    │ matchmaking.js (queue, rooms, per-user │          │
│ useCountdown (server clock)  │                    │   lock) → engine.js (state machine,    │──────────┘
└──────────────────────────────┘                    │   timers) → resultService.js (XP etc.) │  every answer, every
      dev: Vite proxies /api and /socket.io → :4000 └──────────────────────────────────────┘  phase result persisted
      prod: Express serves client/dist (SERVE_CLIENT)
```

* **HTTP**: `client/src/api/http.ts` → relative `/api/...` with `Authorization: Bearer` (`getToken()` from `lib/storage`). Errors are the contract envelope `{ error: { code, message, details } }`; a 401 fires `onUnauthorized` → `AuthContext.logout` (`client/src/context/AuthContext.tsx:77`).
* **Socket**: `client/src/lib/socket.ts:53-61` connects same-origin with `auth: { token }`; the server authenticates in `io.use` (`server/src/game/socket.js:22-37`; token from `auth` or `Authorization` header only — the query string is no longer accepted). Each socket joins room `user:<id>` (`socket.js:68`) and receives `session:ready` with `activeMatchId / queue / room` (`socket.js:79-86`) so a refreshed tab resynchronises without client-side state.
* **Routers → models**: `server/src/app.js:74-85` mounts `/api/health`, `/api/auth` (public), then every other router behind `requireAuth` and `/api/admin` behind `requireRole('admin')`. `requireAuth` re-loads the user from MongoDB on every request (role changes take effect immediately on HTTP).
* **Match engine**: `server/src/game/engine.js` keeps live matches in process memory (`matches`, `userMatch`, `pending`, `unsettled` — `engine.js:26-29`), runs one `setTimeout` per phase (`schedule`, `:196-208`), snapshots the sampled questions **onto the Match document at creation** (`:129-153`), persists each accepted answer with a guarded `$push`/`$inc` before acking (`:376-399`), and hands the finished match to `resultService.finalize` with a retry ladder `[0, 1, 3, 7] s` (`:252-292`, `FINALIZE_RETRY_DELAYS_MS` `:30`). If no result can be obtained the match is parked in `unsettled`, players get `match:state { phase:'finished', resultPending:true }` (`:67,282`), and the sweep's `settleUnsettled()` (`:313-331`) re-emits `match:finished` once the database answers.
* **Result service**: `server/src/game/resultService.js` — compare-and-set `active → finalizing` (`:33-37`), compute once and persist the computation on the Match before touching any user (`:82-150`), apply `$inc` per user/weekly row guarded by `settledMatchIds` (`:152-195`), commit `finalizing → finished` (`:198`). A boot sweep resumes `finalizing` and abandons `active` leftovers (`:232-261`, `server/src/server.js:48`); a 15 s periodic sweep retries unsettled matches and, every fourth tick, resumes `finalizing` documents older than 30 s (`server.js:52-70`).

### 2.2 Match lifecycle (server-timed)

```
queue:join / room:join ──▶ createMatch ──▶ countdown ──▶ question[i] ──▶ reveal ──▶ … ──▶ finished
      (matchmaking.js)      (engine.js:103)  countdownMs   timeLimitMs      revealMs           finalize()
                                                             │ match:answer (ack) → match:score to both
                                                             │ all answered → closeQuestion early
                                                             └ deadline + 150 ms grace → QUESTION_CLOSED
```

Every `match:state` carries `serverTime`, `phaseStartedAt`, `phaseEndsAt` and (in `question`) `question.endsAt`; `correctIndex`/`explanation` appear only in `reveal` (`engine.js:51-90 stateFor`). The client never computes a deadline — `lib/time.ts` keeps a server-clock offset and `useCountdown` renders the remaining time (`client/src/hooks/useCountdown.ts`), so AC-03 is enforced by the server and merely displayed by the client.

---

## 3. Authority boundaries (who decides what)

| Concern | Authority | Where | Client role | Verified |
|---|---|---|---|---|
| Identity / role | Server (JWT HS256, 7 d; user re-loaded per request & per socket connect) | `services/authService.js:25` (`algorithms:['HS256']`, issuer), `middleware/auth.js`, `socket.js:22-37` | Stores token, sends it | ✔ tests + driver |
| Who is in a match | Server (`pending` reservation + `userMatch` + partial unique index `one_active_match_per_user`) | `engine.js:103-119`, `models/Match.js:79`, `matchmaking.js:63-68,34-43` | Navigates on `queue:status/room:status matched` | ✔ race probe 0/4 after fix |
| Question set & order | Server, snapshotted on the Match at creation (`$sample`) | `engine.js:129-153`, `services/questionService.js` | Renders | ✔ AC-01, AC-06 |
| Timers / phase transitions | Server `setTimeout` per phase; deadline check on answer with 150 ms grace | `engine.js:196-246,353` | Displays countdown only | ✔ AC-03 |
| Answer acceptance, correctness, points | Server; persisted before ack (write verified via `matchedCount`); duplicate = idempotent ack; closed = `QUESTION_CLOSED` | `engine.js:334-418` | Optimistic UI only for its own selection | ✔ driver |
| Live scores | Server emits `match:score` to both players after the durable write | `engine.js:402-413` | Displays | ✔ AC-02, NFR-01 |
| Outcome, XP, badges, streaks, weekly | Server, exactly-once via `settledMatchIds` guards | `resultService.js:61-201`, `game/scoring.js`, `services/badgeService.js` | Refreshes `/api/auth/me`, invalidates caches | ✔ AC-04, FR-07, FR-10 |
| Rank position / tier | Server computes on read (`positionOf`, `tierForXp`) | `services/leaderboardService.js`, `services/rankService.js` | Displays | ✔ AC-05 |
| Content CRUD | Server, admin-only; one validator for create/update/bulk | `routes/admin.js:40-80`, `app.js:83` | Admin pages call it | ✔ FR-09 |
| Secrets / config | `config/env.js` (fail-closed in production for `JWT_SECRET`; seed needs explicit admin creds) | `env.js:62-72`, `seed/seed.js:144` | — | ✔ NFR-03 |

Nothing of consequence is decided on the client. The one place the client holds authority-like state is `SocketContext.activeMatchId`, and that is where the first remaining defect lives (§5 #1).

---

## 4. Specification status (as built, as verified)

| Req | Requirement | Status | Evidence / notes |
|---|---|---|---|
| FR-01 | Register / login | **Done** | `routes/auth.js` (field whitelist, bcrypt, rate-limit); jest `api.test.js`; driver |
| FR-02 | XP & rank on profile | **Done** | `/api/profile`, `/api/auth/me` → `xp`, `rank.tier/position`; AC-04 driver: +125 XP after a perfect win |
| FR-03 | Two-player real-time matches | **Done** | Queue + private rooms; `createMatch` requires exactly two users; self-join blocked (`ROOM_OWN`) |
| FR-04 | Per-question countdown | **Done** | Server deadline; `MATCH_QUESTION_MS` is a fallback, per-question `timeLimitMs` (5–60 s) wins; `MATCH_QUESTION_MS_CAP` for tests — documented in CONTRACT §4 |
| FR-05 | Live score updates | **Done** | `match:score` after each accepted answer (no page refresh) |
| FR-06 | Global leaderboard | **Done** | `xp desc, wins desc, createdAt asc`; index `users {xp:-1,'stats.wins':-1,createdAt:1}` |
| FR-07 | Weekly leaderboard (Should) | **Done** | `WeeklyScore` upsert per finished match, ISO week key, `me` row |
| FR-08 | Categories | **Done** | Seed: technical / aptitude / logical, 15 valid questions each (fixture validated 45/45) |
| FR-09 | Admin panel | **Done** | Server CRUD + stats; client `pages/admin/*` compile (`tsc` clean); UI not browser-exercised by this reviewer |
| FR-10 | Badges / bonus XP (Should) | **Done** | `first_match`, `first_win`, `perfect_match`, streak badges; `daily_first` bonus observed |
| NFR-01 | Real-time, no polling | **Done** | All match traffic over Socket.IO; HTTP only for lists/profile |
| NFR-02 | Concurrent matches / indexes | **Done (single process)** | Indexed hot paths; in-memory engine is per-process — see §6 |
| NFR-03 | Security | **Done** | All non-auth routes behind JWT; admin behind role; secrets via env; `.env.example` only; production guards; redacted URI log |
| NFR-04 | Durability on disconnect | **Done** | Answer persisted before ack & write verified (`matchedCount`); in-flight writes drained before finalisation; reconnect restores state (jest "reconnect mid-match") |
| NFR-05/06/07 | UX / responsive / a11y | **Present, not audited here** | Covered by `docs/ACCESSIBILITY.md` |
| NFR-08 | Maintainability | **Done** | Layered server (`routes → services/game → models`), typed client contract (`types/index.ts` mirrors CONTRACT), README, docs |
| AC-01 | Same question set for both | **Verified** | Snapshot on Match; driver compared both players' question text/options |
| AC-02 | Opponent sees score without refresh | **Verified** | `match:score` received by the non-answering socket |
| AC-03 | Countdown zero closes & advances | **Verified** | Reveal arrives without the second player answering; late answer → `QUESTION_CLOSED` |
| AC-04 | XP / rank updated after match | **Verified** | `/api/auth/me` XP, tier; weekly row |
| AC-05 | Leaderboard ordered by XP | **Verified** | `/api/leaderboard/global` order; `me.position` |
| AC-06 | New admin question available next match | **Verified** | `$sample` at creation reads current `isActive` questions; jest "admin content → match" |

Test evidence (isolated copies, no project files touched): server jest **12/12** (isolated copy, mongodb-memory-server); client `tsc -b` **clean**, vitest **220/223** (3 failures are test-side: a hoisted `vi.mock` ordering error in `useMatch.test.tsx`, two expectation mismatches in `ui-primitives.test.tsx`).

---

## 5. Top five remaining correctness / integration issues

Severity reflects user impact in the current tree. Each item names exact files and a concrete remediation; none was applied by this reviewer.

### #1 — Client "active match" lock is cleared only by the Battle page, and only when a result arrived  (**Medium**, client)

**Where.** `client/src/context/SocketContext.tsx:100-102` — `onMatchState` sets `activeMatchId` when `status === 'active'` but never clears it; there is no `match:finished` listener in the context. The only clearing call is `client/src/pages/Battle.tsx:85-95`, and it runs only when `result` is non-null. The server's new "unsettled" path (§7) deliberately sends `match:state { phase:'finished', resultPending:true, result:null }` and **no** `match:finished` until the database answers (`server/src/game/engine.js:278-283`); the client has no notion of `resultPending` (no occurrence under `client/src`), and `client/src/types/index.ts:237` types `MatchResultPlayer.outcome` as non-null although abandoned matches carry `null`.

**Effect.**
1. A player who navigates away from `/battle/:id` before the match ends (dashboard, leaderboard — the socket stays connected) keeps a stale `activeMatchId`: the lobby shows "match in progress / Rejoin" and disables *Find match* / *Create room* (`pages/Lobby.tsx:135,196,240,266`) until they click Rejoin or reload. Server state is correct (`session:ready.activeMatchId` would be `null`).
2. During an unsettled finalisation `Battle.tsx:262-268` shows "Finalising the result…" — correct — but with no explanation, no give-up path, and no fallback fetch of `GET /api/matches/:id`; if the player leaves the page meanwhile, the eventual `match:finished` has no listener and case 1 applies permanently for that session.

**Remediation.**
* `SocketContext.tsx`: add `socket.on('match:finished', (ev) => setActiveMatchId((cur) => (cur === ev.matchId ? null : cur)))` next to the existing listeners, and make `onMatchState` clear the id when `state.status !== 'active' && !state.resultPending && state.matchId === cur`.
* `types/index.ts`: add `resultPending: boolean` to `MatchState` (CONTRACT §3.4 already documents it); `:237` `outcome: Outcome | null`.
* `Battle.tsx`: when `state.resultPending`, show "Your answers are saved — the result is being recorded" and a *Back to lobby* button that calls `clearActiveMatch`; keep listening for `match:finished` from any page (e.g., a toast from `SocketContext`) so the XP update is visible wherever the player is.

### #2 — Unsettled-match recovery *waits* on a half-finalised document instead of resuming it  (**Low–Medium**, server; the bulk of this item was fixed at 13:02, see §7)

**Where.** `server/src/game/engine.js:262-292` now retries `resultService.finalize` with delays `[0, 1, 3, 7] s` and parks failures in `unsettled`; `settleUnsettled()` (`:313-331`, driven by the 15 s sweep, `server/src/server.js:55-61`) calls **`finalize`** again. But `finalize` only *claims* `active` documents; for a document already in `finalizing` it waits 20 × 250 ms for "someone else" and returns `null` (`resultService.js:40-48`). Nobody else exists in a single process. The idempotent re-runner is `resultService.resume()` (`:52-59`), which the engine never calls; only the DB sweep does, every fourth tick and only for documents older than 30 s (`server.js:62-65`).

**Effect.** The common failure ("DB unreachable before the claim") is handled well. The less common one — the claim succeeded, then `settle()` threw (e.g. a transient error during the `User.updateOne` loop) — leaves the document in `finalizing`; every engine retry and every 15 s sweep spends 5 s waiting and gives up, until the 60 s DB sweep resumes it, after which the next 15 s tick finally delivers `match:finished`. Players wait roughly 30–75 s with `resultPending`, each sweep tick blocks for 5 s per such match, and the log fills with "still unsettled". XP is applied exactly once regardless (`settledMatchIds` guards).

**Remediation.**
* `settleUnsettled()` and the retry loop in `finish()`: try `await resultService.resume(matchId)` first (it returns the result for `finalizing`, `finished` and `abandoned` documents, `null` only for `active`), and fall back to `finalize(...)` when `resume` returned `null`. One-line change in each place; no contract impact.
* Keep the DB sweep as the safety net for documents left `finalizing` by a *previous* process.
* `attach()` (`engine.js:443-449`): when the in-memory match is `finished` with `result === null`, try `resultService.resume(live.id)` before answering so a reconnecting player gets the result as soon as the DB is back rather than at the next tick.

### #3 — A partner's `ALREADY_IN_MATCH` is relayed to the caller with the partner's `matchId`; the client treats it as its own  (**Low–Medium**, server + client)

**Where.** `server/src/game/engine.js:106-110` throws `ALREADY_IN_MATCH` with `{ matchId }` for *either* user of a pair; `matchmaking.js:72-80` and `:116-125` rethrow unchanged to the caller's ack. On the client, `SocketContext.tsx:143` and `:163` do `if (err.code === 'ALREADY_IN_MATCH' && err.matchId) setActiveMatchId(err.matchId)` and `Lobby.tsx:96` navigates to `/battle/<that id>`.
The window that leaves a stale queue entry still exists: `matchmaking.js:86-112` runs `assertFree` at `:87` **before** the awaits at `:88-89`, checks `queue.has(uid)` only at `:92` (after them) and `queue.set` at `:109` without re-running `assertFree`. A user already in the queue who sends a second `queue:join` (two tabs / double click — the per-user lock at `:34-43` only serialises *in-flight* calls) can be paired by someone else during those awaits and then re-queued while in a live match.

**Effect.** The *next* joiner is handed the stale user's match id, navigates to it and lands on "Not your duel" (`NOT_PARTICIPANT`); they must click *Find match* again (the stale entry is removed by then). No data corruption — the partial unique index and `pending` set keep the invariant — but it is a confusing hop that originates in the server relaying another user's error.

**Remediation.**
* `matchmaking.js`: move `if (queue.has(uid)) throw ALREADY_QUEUED` above `:88`, and call `assertFree(user)` again immediately before `:109` and before `startMatch` at `:117`.
* In both `catch` blocks (`:118`, `:188`): `if (err.code === 'ALREADY_IN_MATCH' && err.matchId !== engine.activeMatchFor(uid)) { /* partner was busy */ queue.delete(partner.userId); throw socketError('PARTNER_UNAVAILABLE', 'Your opponent became unavailable, please try again'); }` (or simply retry the pairing loop once). Add `PARTNER_UNAVAILABLE` to CONTRACT §3.2.
* Client (`SocketContext.tsx:143,163`): only adopt `err.matchId` when it equals the `activeMatchId` reported by the latest `session:ready`, or when the message/code indicates the caller — never blindly.

### #4 — Socket event handlers are registered after an `await` on connect  (**Low**, server, latent)

**Where.** `server/src/game/socket.js:65-122`: the reconnect block `await engine.attach(...)` (`:87-94`) runs before `handle(socket, 'queue:join' …)` through `'ping:time'` (`:97-122`) are attached.

**Effect.** Today `attach()` for an in-memory match resolves in a microtask, so no event can slip in between; but `attach()` already has an asynchronous DB path (`engine.js:451`) and #2's remediation adds another. The moment that path is taken on connect, any event the client emits right after `connect` (the client does emit `match:join` immediately — `useMatch.ts`) is silently dropped: no ack, 8 s client timeout, "Could not join the duel".

**Remediation.** Register all `handle(...)` calls and the `disconnect` listener first (they are synchronous), then run the `session:ready` / reattach block. Zero behaviour change otherwise.

### #5 — Live match state is process-local and not resumable  (**Medium as an architectural risk**, documented limitation)

**Where.** `server/src/game/engine.js:26-29` (`matches`, `userMatch`, `pending`, `unsettled` maps), `:196-208` (`setTimeout` per phase), `models/Match.js` (no `phase`, `questionIndex`, `phaseEndsAt` fields), `resultService.js:246-252` + `server.js:48` (boot marks every `active` match `abandoned`, no XP), `matchmaking.js:27-30` (queue and rooms in memory). CONTRACT §3.5.7 documents this.

**Effect.** A crash or deploy mid-match voids every live duel (graceful `SIGTERM` at least notifies players — `engine.js:498-535`), and a second server instance would split the queue and could not see the other's matches (Socket.IO rooms are per process). Acceptable for the prototype, but it is the one structural decision that bounds NFR-02/NFR-04 and should be a conscious roadmap item rather than an incidental one.

**Remediation (incremental, no rewrite).**
1. Persist the phase cursor on each transition: `Match.updateOne({_id}, {$set: {phase, questionIndex, phaseStartedAt, phaseEndsAt}})` in `startCountdown/startQuestion/closeQuestion` (one small write per phase; answers are already durable).
2. Replace the boot-time `abandon active` with `resume active`: rebuild `live` from the document, and if `phaseEndsAt` is in the past advance the state machine (close question / start next) before re-arming the timer — players reconnect via the existing `session:ready → match:state` path.
3. For multi-instance: `@socket.io/redis-adapter` for `io.to('user:<id>')`, a Redis/Mongo-backed queue + room store, and a per-match owner lease so exactly one instance runs the timers. The unique partial index already protects the "one active match per user" invariant across processes.

---

## 6. Secondary observations (no action required for the demo)

| # | Area | Observation | Suggested owner |
|---|---|---|---|
| S-1 | Contract drift | `MatchResultPlayer.outcome` is `null` for abandoned matches; `MatchSummary.status` never shows `finalizing` (mapped to `active`, `Match.js:84`) — document both. CONTRACT §5 still promises four seeded categories incl. "General Knowledge"; the seed ships three (the spec names three). New error codes/messages (`ROOM_OWN`, "Your match is being created", `NOT_FOUND` from `resolveCategory`) should be listed in §3.2. | contract / api-doc |
| S-2 | Seed path bypasses the validator | `server/seed/seed.js:124` upserts with `Question.updateOne(..., { upsert: true })` without `runValidators`; `routes/admin.js` exports `validateQuestionBody` — run it per fixture and pass `runValidators: true, setDefaultsOnInsert: true`. Current fixture passes (45/45 checked against the schema rules). | content / server |
| S-3 | Compose `full` profile defaults | `docker-compose.yml:32-34` defaults `JWT_SECRET` to `change-me-in-production` and `SEED_ON_START` to `true`; the image sets `NODE_ENV=production` (`server/Dockerfile:19`), so the server **refuses to boot** without a real secret (fail-closed, good) and silently disables the seed unless `ADMIN_EMAIL/ADMIN_PASSWORD` are set → an empty app where every `queue:join` returns `NO_QUESTIONS`. Use `${JWT_SECRET:?set JWT_SECRET in .env}` and document `docker compose exec app node server/seed/seed.js`. | operations |
| S-4 | Event ordering | `match:finished` is emitted before the terminal `match:state` (`engine.js:286-287`); the client handles either order, but CONTRACT says "together" — fine, just keep it documented. | contract |
| S-5 | `correctIndex` not `select:false` | Accepted by the server maintainers: all player paths go through `stateFor`/`toPublic`, and leak-guard tests cover list/state payloads. Keep the tests; consider a lint rule against `res.json(question)` in non-admin routers. | server |
| S-6 | Weekly tie-break | `updatedAt asc` is not stable across equal rows; use `userId asc` as the final key (`leaderboardService.js`). | server |
| S-7 | Client tests | 3 vitest failures are test-side (hoisted `vi.mock` referencing a top-level class; two assertions out of date with the primitives). | frontend-tests |
| S-8 | Timer semantics | `MATCH_QUESTION_MS` only applies when a question lacks `timeLimitMs` (schema min 5000); CONTRACT §4 now says so and adds `MATCH_QUESTION_MS_CAP` — make the root `.env.example` comment match. | readme / operations |
| S-9 | Disconnected opponent | Timers keep running while a player is offline (by design, CONTRACT §3.5); UI explains it (`Battle.tsx:179-188`). Consider pausing the *first* question's start if a player has not yet attached, to avoid a dead first question on slow devices. | gameplay (rule decision) |

---

## 7. Fixed during the review window (verified against the final tree)

| Original finding | Evidence then | Evidence now |
|---|---|---|
| One user in two live matches (reserve after `await`s) | Reproduced **6 / 8** runs with a two-socket race driver | `pending` set reserved before the first await (`engine.js:111-118`) + partial unique index (`Match.js:79`) + per-user lock (`matchmaking.js:34-43`); **0 / 4** runs, second join acks `ALREADY_IN_MATCH: Your match is being created` |
| `finalize()` unbounded recursion on a `finalizing` doc | Still looping after 3 s | Bounded 20 × 250 ms (`resultService.js:9-10,40-48`); driver: returns `null` after **5 059 ms**; stuck matches resumed by the 60 s sweep |
| Non-atomic XP/stats (`$set` of whole `stats`) | Read-modify-write | `$inc`/`$max` + `settledMatchIds` guards on `users` and `weeklyscores` (`resultService.js:159-194`, `User.js:42`, `WeeklyScore.js:13`) |
| Answer write result ignored / in-flight writes lost at finish | Ack could lie | `matchedCount` checked with rollback (`engine.js:386-391`); `pendingWrites` drained before `finalize` (`:264`) |
| Stale handshake user for `xpBefore` / `players[].xp` | Stale from 2nd match | Fresh `User.find` per match (`engine.js:121-124`) |
| Vite proxy fallback `:5000` vs server `:4000`; smoke script event names | Mismatch | `vite.config.ts:13` → `http://localhost:4000`; `scripts/smoke.mjs:88-109` uses contract names |
| Token accepted from `?token=` query | Logged by proxies | Removed (`socket.js:24-27`) |
| `jwt.verify` without `algorithms` | Alg confusion risk | `algorithms: ['HS256'], issuer` (`authService.js:25`) |
| `MONGO_URI` logged verbatim | Credentials in logs | Redacted (`index.js:20`) |
| `Number()` coercion of `optionIndex` | `null → 0` | `typeof` check, no coercion (`socket.js:115-116`, `engine.js:340-343`) |
| `match:finished { result: null }` with no recovery push (this review's original #2) | Players stuck on "Finalising…" until retention expired | 13:02: retry ladder `[0,1,3,7] s`, `unsettled` map, `resultPending` in `match:state`, `settleUnsettled()` re-emits `match:finished` from the 15 s sweep (`engine.js:30,262-331`, `server.js:52-70`, CONTRACT §3.4). Residual: §5 #2 (use `resume`, not `finalize`, when retrying) |

---

## 8. How this review was verified

* **Static**: read every file under `server/src`, `server/seed`, `client/src` (pages, hooks, context, api, lib, types), `docs/CONTRACT.md`, compose/Dockerfile, env examples; cross-checked client API paths and socket event names against the server routers and `socket.js` (all match).
* **Dynamic (isolated copies only, nothing executed inside the project tree)**:
  * Isolated server copy — `NODE_ENV=test jest --runInBand`: 12/12 (mongodb-memory-server).
  * Two-socket driver script (outside the repository) — full two-socket happy path with `MATCH_COUNTDOWN_MS=150 MATCH_REVEAL_MS=150 MATCH_QUESTION_MS_CAP=1500 MATCH_QUESTION_COUNT=3`: countdown → 3 × question/reveal → finished; late answer `QUESTION_CLOSED`; duplicate idempotent; `match:score` to the opponent; XP 125 (win 50 + correct 30 + perfect 25 + daily-first 20); badges; weekly row; leaderboard order; `/api/matches/:id` review of 3 questions; DB scores equal live scores.
  * Race driver script (outside the repository) — Race A (room join + queue join same tick) and Race B (finalize on a `finalizing` doc); results in §7.
  * Isolated client copy — `npm install`, `tsc -b --noEmit` (clean), `vitest run` (220/223).
* **Not verified here**: visual/accessibility behaviour of the client in a browser (covered by `docs/ACCESSIBILITY.md` and `docs/DEMO.md`), Docker image build.

---

## 9. Answers to the coordination questions

* **Q1 — Who owns the state machine?** `server/src/game/engine.js` exclusively; `matchmaking.js` only decides *who* plays and delegates creation; `resultService.js` is the only writer of outcomes/XP; sockets never mutate state directly.
* **Q2 — Are questions snapshotted?** Yes — sampled with `$sample` from `isActive` questions at creation and copied onto `Match.questions` (`engine.js:129-153`); later admin edits never affect a running match, and the next match sees them (AC-06).
* **Q3 — Shared events module?** No shared package; the contract lives in `docs/CONTRACT.md` and is mirrored by `client/src/types/index.ts` + `client/src/lib/socket.ts` (typed event maps). Names match on both sides today; S-1 lists the small payload/type drifts.
