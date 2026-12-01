# SkillDuels — API & Realtime Contract (v1.4)

This document is the single source of truth for the HTTP API and Socket.IO protocol
between the Express/Socket.IO server (`server/`), the React client (`client/`), and
the automated tests. If server behaviour and this document disagree, the document is
updated **together** with the code in the same change.

- Server default port: **4000** (`PORT`). All HTTP routes live under `/api`.
- Socket.IO is served from the same HTTP server on the default namespace `/`
  (path `/socket.io`).
- The Vite dev server (port 5173) proxies `/api` and `/socket.io` to `http://localhost:4000`,
  so the client can use relative URLs. The client may also set `VITE_API_URL`.
- All timestamps are **milliseconds since epoch (UTC)**, produced by the server.
- IDs are MongoDB ObjectId strings. Every JSON entity exposes `id` (never `_id`).

---

## 1. Conventions

### 1.1 Authentication

- JWT bearer tokens: `Authorization: Bearer <token>`.
- Tokens are HS256 (algorithm pinned on verify), signed with `JWT_SECRET`, issuer `skillduels`
  (`iss` is required on verify), expiring after `JWT_EXPIRES_IN` (default `1d`).
  Payload: `{ sub: <userId>, role: "player" | "admin", tv: <tokenVersion>, iss: "skillduels", iat, exp }`.
  The role used for authorisation is always re-read from the database on every request,
  so a promotion/demotion takes effect immediately; there is no refresh token.
- `tv` must equal the user's current token version (a token without `tv` counts as `0`).
  `POST /api/auth/logout` increments it, which revokes every token that user holds.
- **Every** `/api` route requires a valid token except:
  `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/health`.
- Routes under `/api/admin/**` additionally require `role === "admin"`.
- Socket.IO connections authenticate with the same token (see §3.1).

### 1.2 Error envelope

All errors (HTTP and socket acks) use one shape:

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "Human readable", "details": { "field": "reason" } } }
```

| HTTP status | `code`                     | When                                                   |
| ----------- | -------------------------- | ------------------------------------------------------ |
| 400         | `VALIDATION_ERROR`         | Bad/missing fields (`details` maps field → message)    |
| 401         | `UNAUTHORIZED`             | Missing/invalid/expired token, wrong credentials       |
| 403         | `FORBIDDEN`                | Authenticated but not allowed (role or ownership)      |
| 404         | `NOT_FOUND`                | Unknown resource                                       |
| 409         | `CONFLICT`                 | Duplicate email/username/category name                 |
| 429         | `RATE_LIMITED`             | Too many auth attempts                                 |
| 500         | `INTERNAL_ERROR`           | Unexpected                                             |

Successful responses are plain JSON objects (no `data` wrapper). Lists are wrapped
in a named key (`categories`, `entries`, `matches`, ...).

### 1.3 Pagination

`?page=1&limit=20` (1-based). Responses include `{ page, limit, total }` alongside the list.

### 1.4 Shared entity shapes

**User (public)** — returned everywhere a user is embedded:

```json
{
  "id": "66f0...",
  "username": "ada",
  "email": "ada@example.com",          // only present for the user themself or admins
  "role": "player",                    // "player" | "admin"
  "xp": 1240,
  "rank": { "tier": "Silver", "position": 7, "nextTier": "Gold", "nextTierXp": 1500 },
  "badges": [
    { "key": "first_win", "name": "First Blood", "description": "Win your first duel", "icon": "🏆", "earnedAt": 1700000000000 }
  ],
  "stats": {
    "matchesPlayed": 12, "wins": 7, "losses": 4, "draws": 1,
    "correctAnswers": 61, "questionsAnswered": 84,
    "currentWinStreak": 2, "bestWinStreak": 4,
    "dailyStreak": 3, "lastPlayedAt": 1700000000000
  },
  "createdAt": 1699990000000,
  "onboardingPending": false             // only present for the user themself (never for admins viewing others)
}
```

Rank tiers by lifetime XP (position = 1 + number of users with strictly more XP):

| Tier     | Min XP |
| -------- | ------ |
| Bronze   | 0      |
| Silver   | 500    |
| Gold     | 1500   |
| Platinum | 3500   |
| Diamond  | 7000   |
| Master   | 12000  |

**Category**

```json
{ "id": "...", "name": "Technical", "slug": "technical", "description": "Programming & CS", "icon": "💻", "questionCount": 42, "isActive": true, "createdAt": 0, "updatedAt": 0 }
```

`questionCount` counts active questions only.

**Question (admin view, includes answer)**

```json
{
  "id": "...", "categoryId": "...", "text": "What does HTTP stand for?",
  "options": ["Hyper Text Transfer Protocol", "...", "...", "..."],
  "correctIndex": 0, "difficulty": "easy", "explanation": "optional",
  "timeLimitMs": 15000, "isActive": true, "createdAt": 0, "updatedAt": 0
}
```

Rules: 2–6 options, `correctIndex` within range, `difficulty ∈ {easy, medium, hard}`,
`timeLimitMs` 5000–60000 (default 15000). Players **never** receive `correctIndex`
until the reveal phase of a match (§3.4).

**MatchSummary** (history lists)

```json
{
  "id": "...", "status": "finished",            // "active" | "finished" | "abandoned"
  "category": { "id": "...", "name": "Technical" },
  "questionCount": 7,
  "players": [
    { "userId": "...", "username": "ada", "score": 520, "correctCount": 5, "xpEarned": 110 },
    { "userId": "...", "username": "linus", "score": 310, "correctCount": 3, "xpEarned": 45 }
  ],
  "winnerId": "...",                              // null on draw
  "draw": false,
  "endReason": "completed",                       // "completed" | "forfeit" | "abandoned"
  "startedAt": 0, "finishedAt": 0
}
```

---

## 2. HTTP API

### 2.1 Health

`GET /api/health` → `200 { "status": "ok", "db": "connected", "uptimeSec": 12, "serverTime": 0 }`;
`503 { "status": "degraded", "db": "disconnected", ... }` when MongoDB is unreachable (readiness probe).

### 2.2 Auth

| Method | Path                 | Body                               | Response                               |
| ------ | -------------------- | ---------------------------------- | -------------------------------------- |
| POST   | `/api/auth/register` | `{ username, email, password }`    | `201 { token, user }`                  |
| POST   | `/api/auth/login`    | `{ email, password }` (`email` may also be a username) | `200 { token, user }` |
| GET    | `/api/auth/me`       | —                                  | `200 { user }`                         |
| POST   | `/api/auth/logout`   | — (bearer)                         | `204`; revokes all of the user's tokens and disconnects their sockets |

Validation: `username` 3–20 chars `[a-zA-Z0-9_]`, unique (case-insensitive); `email`
valid & unique (case-insensitive); `password` ≥ 8 chars and ≤ 72 bytes (UTF-8). Duplicate → `409 CONFLICT`
(`details.username` / `details.email`). Wrong credentials → `401 UNAUTHORIZED`.
Rate limits (per IP, `429 RATE_LIMITED`, disabled when `NODE_ENV=test`): login 30 per
15 min, register 30 per hour, all of `/api` 1200 per 15 min. IPs are taken from the socket
unless `TRUST_PROXY` is set.

The **first** registered user is NOT automatically admin. Admins are created by the
seed script (`npm run seed`) or `ADMIN_EMAIL`/`ADMIN_PASSWORD` env bootstrapping
(see README). Admins can promote others via §2.7.

### 2.3 Categories (player-facing)

| Method | Path                     | Response                                              |
| ------ | ------------------------ | ----------------------------------------------------- |
| GET    | `/api/categories`        | `200 { categories: [Category] }` (active only)        |
| GET    | `/api/categories/:id`    | `200 { category }`                                    |

### 2.4 Leaderboards

`GET /api/leaderboard/global?limit=50&page=1`

```json
{
  "entries": [ { "position": 1, "userId": "...", "username": "ada", "xp": 1240, "tier": "Silver", "wins": 7, "matchesPlayed": 12 } ],
  "page": 1, "limit": 50, "total": 231,
  "me": { "position": 7, "userId": "...", "username": "me", "xp": 900, "tier": "Silver", "wins": 3, "matchesPlayed": 5 }
}
```

Ordering: `xp` desc, then `wins` desc, then `createdAt` asc (stable).

`GET /api/leaderboard/weekly?limit=50&page=1`

```json
{
  "weekKey": "2026-W41", "weekStart": 0, "weekEnd": 0,
  "entries": [ { "position": 1, "userId": "...", "username": "ada", "xpEarned": 310, "matchesPlayed": 4, "wins": 3 } ],
  "page": 1, "limit": 50, "total": 18,
  "me": { "position": 3, "xpEarned": 120, "matchesPlayed": 2, "wins": 1 } // or null if no matches this week
}
```

Weeks are ISO weeks (Monday 00:00:00 UTC → Sunday 23:59:59.999 UTC). Weekly XP is
the sum of `xpEarned` from matches finished in that week (bonus XP included).

### 2.5 Profile & history

| Method | Path                               | Response                                                                 |
| ------ | ---------------------------------- | ------------------------------------------------------------------------ |
| GET    | `/api/profile`                     | `200 { user, weekly: { weekKey, xpEarned, matchesPlayed, wins }, recentMatches: [MatchSummary] (≤5) }` |
| GET    | `/api/profile/history?page&limit`  | `200 { matches: [MatchSummary], page, limit, total }` (newest first)     |
| POST   | `/api/profile/onboarding`          | `204` — marks the caller's welcome flow as done (`onboardingPending: false`) |
| GET    | `/api/profile/:userId`             | `200 { user, weekly, recentMatches }` — public view (no email)           |
| GET    | `/api/matches/:matchId`            | `200 { match }` — participants or admin only (`403` otherwise)           |

`GET /api/matches/:matchId` for a **finished** match returns the summary plus a
`review` array: `[{ index, text, options, correctIndex, explanation, answers: { "<userId>": { optionIndex, correct, points, timeMs } } }]`.
For an **active** match the `review` key is omitted (no answer leaks); use the socket.

### 2.6 Badges

`GET /api/badges` → `200 { badges: [ { key, name, description, icon } ] }` — full catalog.

Badge catalog (awarded server-side when a match is finalised):

| key               | name              | rule                                            |
| ----------------- | ----------------- | ----------------------------------------------- |
| `first_match`     | Debut             | Finish your first match                         |
| `first_win`       | First Blood       | Win your first match                            |
| `five_wins`       | Gladiator         | Win 5 matches                                   |
| `perfect_match`   | Flawless          | Answer every question correctly in a match      |
| `win_streak_3`    | On Fire           | Win 3 matches in a row                          |
| `daily_streak_3`  | Consistent        | Play on 3 consecutive days                      |
| `daily_streak_7`  | Dedicated         | Play on 7 consecutive days                      |
| `veteran_25`      | Veteran           | Finish 25 matches                               |
| `sharpshooter`    | Sharpshooter      | 100 lifetime correct answers                    |

### 2.7 Admin (role `admin`)

Categories:

| Method | Path                          | Body                                              | Response                                   |
| ------ | ----------------------------- | ------------------------------------------------- | ------------------------------------------ |
| GET    | `/api/admin/categories`       | —                                                 | `200 { categories }` (incl. inactive)      |
| POST   | `/api/admin/categories`       | `{ name, description?, icon?, isActive? }`        | `201 { category }` (slug generated)        |
| PUT    | `/api/admin/categories/:id`   | any subset of the above                           | `200 { category }`                         |
| DELETE | `/api/admin/categories/:id`   | —                                                 | `200 { deleted: true, questionsDeleted: n }` |

Questions:

| Method | Path                                           | Body / Query                                                         | Response                                   |
| ------ | ---------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------ |
| GET    | `/api/admin/questions?categoryId&search&difficulty&isActive&page&limit` | —                                           | `200 { questions, page, limit, total }`    |
| GET    | `/api/admin/questions/:id`                     | —                                                                    | `200 { question }`                         |
| POST   | `/api/admin/questions`                         | `{ categoryId, text, options[], correctIndex, difficulty?, explanation?, timeLimitMs?, isActive? }` | `201 { question }` |
| POST   | `/api/admin/questions/bulk`                    | `{ questions: [ ...same as above ] }`                                | `201 { inserted: n, questions }`           |
| PUT    | `/api/admin/questions/:id`                     | any subset                                                           | `200 { question }`                         |
| DELETE | `/api/admin/questions/:id`                     | —                                                                    | `200 { deleted: true }`                    |

Users & stats:

| Method | Path                           | Body                      | Response                                     |
| ------ | ------------------------------ | ------------------------- | -------------------------------------------- |
| GET    | `/api/admin/users?search&page&limit` | —                   | `200 { users, page, limit, total }`          |
| PATCH  | `/api/admin/users/:id/role`    | `{ role }`                | `200 { user }` (demoting yourself → `403 FORBIDDEN`) |
| GET    | `/api/admin/stats`             | —                         | `200 { users, categories, questions, matches: { active, finished }, onlineUsers, queueSize }` |

New questions are available to matches **immediately** (questions are sampled from
the database when each match is created — AC-06).

---

## 3. Socket.IO protocol

### 3.1 Connection

```js
import { io } from "socket.io-client";
const socket = io("http://localhost:4000", { auth: { token }, transports: ["websocket", "polling"] });
```

- Missing/invalid token → `connect_error` with `err.message === "UNAUTHORIZED"`.
- Logout disconnects the user's sockets from the server side (`disconnect` reason
  `"io server disconnect"`); clients re-check the session and only reconnect if it is still valid.
- On successful connect the server emits `session:ready`:
  `{ userId, username, serverTime, activeMatchId: string | null, queue: { categoryId, queuedAt } | null, room: { code, categoryId, createdAt } | null }`.
  If `activeMatchId` is set, the socket has already been re-attached to that match and a
  full `match:state` follows immediately (reconnect recovery).
- A user may have several sockets (tabs); all receive match events. Queue/room
  membership is **per user**, not per socket.
- Clients should compute countdowns as `phaseEndsAt - (Date.now() + offset)` where
  `offset = serverTime - Date.now()` is sampled from any server payload.

### 3.2 Acknowledgements

Every client→server event takes an ack callback. Acks are either
`{ ok: true, ...payload }` or `{ ok: false, error: { code, message } }`.

Socket error codes: `VALIDATION_ERROR`, `ALREADY_IN_MATCH`, `ALREADY_QUEUED`,
`NOT_QUEUED`, `NO_QUESTIONS` (category has no active questions), `ROOM_NOT_FOUND`,
`ROOM_FULL`, `ROOM_OWN` (cannot join your own room), `MATCH_NOT_FOUND`,
`NOT_PARTICIPANT`, `MATCH_NOT_ACTIVE`, `WRONG_QUESTION` (index is not the current one),
`QUESTION_CLOSED`, `ALREADY_ANSWERED`, `INTERNAL_ERROR`.

### 3.3 Client → Server events

| Event          | Payload                                              | Ack (`ok: true`)                                         |
| -------------- | ---------------------------------------------------- | -------------------------------------------------------- |
| `queue:join`   | `{ categoryId?: string \| null }` (null/omitted = any category) | `{ status: "queued" }` or `{ status: "matched", matchId }` |
| `queue:leave`  | `{}`                                                 | `{ status: "left" }`                                     |
| `room:create`  | `{ categoryId?: string \| null }`                    | `{ code: "A1B2C3", categoryId }`                         |
| `room:join`    | `{ code }`                                           | `{ matchId }`                                            |
| `room:cancel`  | `{}`                                                 | `{ cancelled: true }`                                    |
| `match:join`   | `{ matchId }`                                        | `{ state: MatchState }` — (re)attach, also triggers `match:state` |
| `match:answer` | `{ matchId, questionIndex, optionIndex }`            | `{ accepted: true, correct, points, timeMs, score }` — or `accepted: false, duplicate: true, correct, points` if this player already answered this question (idempotent) |
| `match:leave`  | `{ matchId }`                                        | `{ left: true }` — forfeits an active match (`alreadyFinished: true` if it had already ended; never an error for a participant) |

`match:answer` payload fields must be JSON numbers (integers); strings, `null`, booleans
or arrays are rejected with `VALIDATION_ERROR` and do **not** consume the player's attempt.
`queue:leave` is best effort: if a pairing was already in flight the ack still says `left`
but a `match:state` follows — `match:state` / `session:ready.activeMatchId` are authoritative.
| `ping:time`    | `{}`                                                 | `{ serverTime }` — for clock-offset estimation           |

Matchmaking rules:

- `queue:join` pairs the user with the earliest waiting player whose `categoryId` is
  equal, or where either side chose "any" (`null`). When both are "any", a random
  active category with questions is used.
- A user in an active match cannot queue or create/join rooms (`ALREADY_IN_MATCH`,
  `error.matchId` is included so the client can resume).
- `queue:join` while already queued → `ALREADY_QUEUED` (call `queue:leave` first to change
  category). `session:ready.queue` tells a reconnecting client it is still queued.
- Joining the queue while in a pending room cancels the room, and vice-versa.
- Rooms expire after 10 minutes if nobody joins. Room codes are 6 chars from
  `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`; `room:join` is case-insensitive.
- When a user's last socket disconnects they are removed from the queue / their room after a
  3 s grace period (a page refresh keeps the slot). While offline they are not matchable.
- Matchmaking calls are serialised per user: a second `queue:join` / `room:*` while one is
  still being processed gets `ALREADY_QUEUED`; a user can never be placed in two matches
  (also enforced by a unique partial index on active matches).
- If match creation fails after a partner was picked (e.g. the category lost its last
  question), the waiting partner stays queued (`queue:status queued` is re-sent) and the
  caller receives the error ack; a room host receives `room:status cancelled` with `reason`.

### 3.4 Server → Client events

| Event             | Payload                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------- |
| `session:ready`   | see §3.1                                                                                 |
| `queue:status`    | `{ status: "queued" \| "left" \| "matched", categoryId, queuedAt, matchId?, matchedAt? }` |
| `room:status`     | `{ code, status: "waiting" \| "started" \| "cancelled" \| "expired", categoryId, matchId? }` |
| `match:state`     | `MatchState` (full authoritative snapshot; sent on every phase change and on (re)join)  |
| `match:score`     | `{ matchId, questionIndex, serverTime, players: [{ userId, score, correctCount, answeredCurrent }], allAnswered }` — sent immediately when any player answers |
| `match:presence`  | `{ matchId, userId, connected: boolean, serverTime }`                                    |
| `match:finished`  | `{ matchId, result: MatchResult }` — emitted together with the final `match:state`       |
| `error`           | `{ code, message }` — rare out-of-band errors                                            |

**MatchState**

```json
{
  "matchId": "...",
  "status": "active",                       // "active" | "finished" | "abandoned"
  "phase": "countdown",                     // "countdown" | "question" | "reveal" | "finished"
  "mode": "queue",                          // "queue" | "room"
  "category": { "id": "...", "name": "Technical" },
  "questionCount": 7,
  "questionIndex": 0,                       // -1 during the initial countdown
  "serverTime": 1700000000000,
  "phaseStartedAt": 1700000000000,
  "phaseEndsAt": 1700000003000,             // null when finished
  "players": [
    { "userId": "...", "username": "ada", "xp": 1240, "tier": "Silver",
      "score": 0, "correctCount": 0, "connected": true, "answeredCurrent": false }
  ],
  "question": {                             // present in "question" and "reveal" phases only
    "index": 0, "text": "...", "options": ["...", "..."],
    "difficulty": "easy", "timeLimitMs": 15000, "startedAt": 0, "endsAt": 0
  },
  "myAnswer": { "optionIndex": 2, "correct": true, "points": 142, "timeMs": 3100 } , // present only if *this* user answered the current question; null otherwise
  "resultPending": false,                   // true when phase is "finished" but the durable result is not available yet (database outage); a `match:finished` follows once settled
  "reveal": {                               // present in "reveal" phase only
    "correctIndex": 2, "explanation": "optional",
    "answers": { "<userId>": { "optionIndex": 2, "correct": true, "points": 142, "timeMs": 3100 } }
  },
  "result": null                            // MatchResult once finished
}
```

Note: `match:state` is personalised per recipient only through `myAnswer`; everything
else is identical for both players.

**MatchResult**

```json
{
  "winnerId": "..." ,                       // null on draw
  "draw": false,
  "endReason": "completed",                 // "completed" | "forfeit" | "abandoned"
  "finishedAt": 0,
  "players": [
    {
      "userId": "...", "username": "ada", "score": 520, "correctCount": 5,
      "outcome": "win",                     // "win" | "loss" | "draw"
      "xpEarned": 130, "xpBefore": 1110, "xpAfter": 1240,
      "tierBefore": "Silver", "tierAfter": "Silver",
      "xpBreakdown": [ { "key": "win", "label": "Victory", "xp": 50 }, { "key": "correct", "label": "5 correct answers", "xp": 50 }, { "key": "daily_first", "label": "First duel today", "xp": 20 }, { "key": "daily_streak", "label": "3-day streak bonus", "xp": 10 } ],
      "newBadges": [ { "key": "perfect_match", "name": "Flawless", "description": "...", "icon": "🎯", "earnedAt": 0 } ]
    }
  ]
}
```

### 3.5 Match lifecycle (server authoritative)

1. **Creation**: when two users are paired the server samples `MATCH_QUESTION_COUNT`
   (default 7, or fewer if the category has fewer active questions; at least 1) random
   active questions from the category, snapshots them into the `Match` document
   (so later edits do not affect a running match), and both players receive the same
   ordered set (AC-01).
2. **countdown** phase: `MATCH_COUNTDOWN_MS` (default 3000). `questionIndex = -1`.
3. **question** phase: lasts `question.timeLimitMs` (per question, default 15000;
   `phaseEndsAt - phaseStartedAt === question.timeLimitMs`).
   Each player may answer **once**; the first accepted answer is final. Server
   timestamps the receipt and computes `timeMs = receivedAt - question.startedAt`.
   A 150 ms grace window after the nominal deadline absorbs timer jitter; anything
   later is `QUESTION_CLOSED`.
   Scoring: correct → `100 + round(50 * remainingMs / timeLimitMs)` points
   (so 100–150), wrong/no answer → 0. Each accepted answer is persisted to MongoDB
   before the ack is sent. A `match:score` broadcast goes to both players immediately
   (AC-02, FR-05). When both have answered, the phase ends early.
4. **reveal** phase: `MATCH_REVEAL_MS` (default 3000). `reveal.correctIndex` is now
   included. Answers arriving after the question closed are rejected with
   `QUESTION_CLOSED` (AC-03). Timer advancement happens server-side even if neither
   player is connected.
5. Steps 3–4 repeat for each question, then **finished**: the server finalises the
   match **exactly once** (atomic status transition), applies XP, stats, badges and
   weekly XP to both users, persists everything, then broadcasts `match:finished`
   and the final `match:state` (AC-04).
6. **Forfeit**: `match:leave` ends the match immediately; the leaver loses with
   `endReason: "forfeit"` and still receives participation XP **if they answered at
   least one question**. A disconnect does **not** forfeit: the match keeps running;
   the absent player's questions time out with 0 points, and they can reconnect at any
   time (`session:ready.activeMatchId`) to resume with the current `match:state`.
7. **Durability of finalisation**: the result (outcome, XP breakdown, badges) is computed
   once and stored on the Match before any user is credited; every user/weekly write is
   guarded by a per-match idempotency marker, so a crash mid-finalisation is resumed on
   the next boot (or by a periodic sweep) without double-crediting. Answer writes still in
   flight are drained before finalisation so a slow last answer is never lost. If the
   database is unreachable when the match ends, the engine retries for ~10 s, then emits a
   `match:state` with `phase: "finished", resultPending: true` and keeps retrying every
   15 s for as long as the process lives; `match:finished` is delivered when it succeeds
   (players who left can see the result in their history once settled).
8. **Participation gate** (anti-farming): a player with zero accepted answers in a match
   gets the win/loss/draw on their record but **no XP, badges or daily-streak credit**.
   A match in which *neither* player answered anything is finalised as
   `status: "abandoned"`, `endReason: "abandoned"` (no XP or stats for anyone; the result
   payload still arrives with `outcome: null` and `xpEarned: 0`).
9. **Server restart / shutdown**: on graceful shutdown live matches are marked
   `abandoned` and players receive a terminal `match:finished`/`match:state`
   (`endReason: "abandoned"`, no XP); matches left `active` by a crash are abandoned on the
   next boot. Documented prototype limitation (timers are process-local).

XP rules (applied at finalisation):

| key            | label                   | xp                                             |
| -------------- | ----------------------- | ---------------------------------------------- |
| `win`          | Victory                 | 50                                             |
| `draw`         | Draw                    | 30                                             |
| `loss`         | Participation           | 15                                             |
| `correct`      | N correct answers       | 10 × correct answers                           |
| `perfect`      | Perfect match           | 25 if every question correct (and ≥ 3 questions) |
| `daily_first`  | First duel today        | 20 for the first finished match of a UTC day   |
| `daily_streak` | N-day streak bonus      | 5 × min(dailyStreak, 6) when `dailyStreak ≥ 2` (max 30) |

XP never decreases. `rank.tier` is derived from lifetime XP (table in §1.4).
`daily_first`/`daily_streak` are granted at most once per UTC day (first *participated*
match of the day); the streak increments when the previous participated match was on
the previous UTC day and resets to 1 after a gap.

---

## 4. Environment variables (server)

| Var                   | Default                                   | Notes                                   |
| --------------------- | ----------------------------------------- | --------------------------------------- |
| `PORT`                | `4000`                                    |                                         |
| `MONGO_URI`           | `mongodb://localhost:27017/skillduels`    | `docker compose up -d mongo` provides it |
| `JWT_SECRET`          | `dev-secret-change-me`                    | Production refuses the default or anything shorter than 32 chars |
| `JWT_EXPIRES_IN`      | `1d`                                      |                                         |
| `TRUST_PROXY`         | unset (off)                               | Express `trust proxy` value when behind a reverse proxy (e.g. `1`) |
| `CLIENT_ORIGIN`       | `http://localhost:5173`                   | CORS / Socket.IO origin (comma-separated list allowed) |
| `MATCH_QUESTION_COUNT`| `7`                                       |                                         |
| `MATCH_COUNTDOWN_MS`  | `3000`                                    |                                         |
| `MATCH_REVEAL_MS`     | `3000`                                    |                                         |
| `MATCH_QUESTION_MS`   | `15000`                                   | Default when a question has no `timeLimitMs` |
| `MATCH_QUESTION_MS_CAP` | `0` (off)                               | If > 0, every question's time limit is capped at this value (tests / blitz mode) |
| `ROOM_TTL_MS`         | `600000`                                  |                                         |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_USERNAME` | unset              | If set, an admin is **created** on boot when the email is unused. An existing non-admin account is never promoted (logged warning). An existing admin's password is synced. A new admin's password must be 8 characters to 72 bytes. |
| `SEED_ON_START`       | `false`                                   | If `true`, runs the seed when the DB is empty. Ignored when `NODE_ENV=production`. |
| `SERVE_CLIENT`        | `false`                                   | If `true`, Express serves `client/dist` (single-container deployment) |
| `LOG_LEVEL`           | `info`                                    |                                         |
| `ALLOW_SEED_RESET`    | unset                                     | Must be `true` for `seed --reset` (never allowed in production) |

Production guard: with `NODE_ENV=production` the server refuses to start unless
`JWT_SECRET` is set and at least 32 characters long.

### Test harness

- `NODE_ENV=test` disables rate limiting and request logging; tests use
  `mongodb-memory-server` unless `MONGO_URI_TEST` is set.
- `server/src/server.js` exports `createServer({ configOverrides, connect })` →
  `Promise<{ config, app, httpServer, io, engine, matchmaking, presence, authService,
  resultService, leaderboardService, listen(port=config.port) → Promise<port>, close() }>`.
  Nothing listens or connects at `require` time. `configOverrides` are merged over
  `process.env` (e.g. `{ MONGO_URI, MATCH_QUESTION_MS_CAP: '1500' }`). `createServer`
  awaits the DB connection, the boot-time `abandoned` sweep and the `ADMIN_*` bootstrap
  before resolving.
- `server/src/app.js` exports `createApp(deps)` (pure Express factory).
- `server/src/db/connect.js` exports `connectDb(uri)`, `disconnectDb()`, `dbState()`.
- `server/src/services/bootstrapService.js` exports `ensureAdmin(config, authService, logger)`.
- Mongoose models: `server/src/models/index.js` → `{ User, Category, Question, Match, WeeklyScore }`
  (collections `users`, `categories`, `questions`, `matches`, `weeklyscores`; `User.role`).
- `npm test` (server) runs **both** `jest` suites in `server/tests/**` and `node:test` suites
  in `server/test/**` (`npm run test:jest`, `npm run test:node`).
- Ready-made Jest harness: `server/tests/setup/testServer.js` → `startTestServer()` with
  `registerUser`, `createAdmin`, `seedCategory`, `connectSocket` (records every event in
  `socket.recorded`, exposes `socket.sessionReady`), `emitAck`, `waitFor`, `waitForAny`, `stop`.
  Jest runs with `MATCH_COUNTDOWN_MS=150 MATCH_REVEAL_MS=150 MATCH_QUESTION_MS_CAP=1500 MATCH_QUESTION_COUNT=3`
  (see `tests/setup/jest.setup.js`).

---

## 5. Seed data contract

`npm run seed` (root) → `server/seed/seed.js`. `npm run seed:reset` wipes content, matches,
weekly scores and player progress first (accounts are kept); it requires
`ALLOW_SEED_RESET=true` (the npm script sets it) and refuses to run in production. It is idempotent (upserts by
category slug and by `(categoryId, text)`) and creates:

- Admin: `ADMIN_EMAIL` / `ADMIN_PASSWORD` when set, otherwise the **development-only**
  default `admin@skillduels.local` / `Admin123!` (username `admin`). In
  `NODE_ENV=production` the env variables are mandatory. If the email already belongs to an
  account whose password differs, the seed leaves that account untouched (no promotion).
- Demo players (never in production): `ada@skillduels.local`, `linus@skillduels.local`,
  `grace@skillduels.local` (password `Player123!`) with starter XP/stats so leaderboards
  are non-empty.
- Categories: Technical (`technical`), Aptitude (`aptitude`), Logical Reasoning (`logical`),
  15 questions each (45 total).

Question bank: `server/data/questions.json` —
`{ categories: [{ name, slug, description, icon }], questions: [{ category: <slug>, prompt, options[], correctIndex, explanation, difficulty, timeLimitMs }] }`
(`prompt` is mapped to `text`). Additional per-category files may be dropped into
`server/seed/data/<slug>.json` as `{ category: {...}, questions: [{ text, ... }] }`.
`SEED_ON_START=true` runs the same seed automatically when the database has no categories.

---

## 6. Change log

- v1.4 — server-side logout (`POST /api/auth/logout`, token claim `tv`), welcome-flow flag
  (`onboardingPending`, `POST /api/profile/onboarding`), 72-byte password limit, CSP allows
  the Fontshare hosts.
- v1.3 — JWT issuer/alg pin + `1d` default, rate-limit values, `TRUST_PROXY`,
  strict numeric socket/admin validation, matchmaking serialisation + failure recovery,
  crash-safe finalisation, graceful-shutdown semantics, `ALLOW_SEED_RESET`.
- v1.2 — participation gate (§3.5 step 7; adopted from the gameplay review A-1/A-2),
  daily bonus timing clarified (A-3).
- v1.1 — `ALREADY_QUEUED` semantics, self-demotion → 403, `mode` in MatchState,
  `session:ready.username`, `queue:status.matchedAt`, `MATCH_QUESTION_MS_CAP`,
  `SERVE_CLIENT`, admin bootstrap never promotes existing players, seed section
  aligned with the shipped question bank (3 categories, 45 questions), test harness section.
- v1.0 — initial contract.
