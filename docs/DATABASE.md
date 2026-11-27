# SkillDuels — Persistence Design (MongoDB / Mongoose)

**Scope:** database design review.
This document is the persistence reference for the server. It describes the collections as implemented in
`server/src/models/*.js`, the write and read paths that touch them, and the changes required to make
result/XP persistence idempotent and recoverable. Items marked **▲ change** were recommendations when this document
was first written; **as of 13:00 UTC the server code has integrated all of them**, so the ▲ paragraphs now describe what the code does and why. Items marked
**✔ verified** were executed against a real `mongod` 7.0.14 with Mongoose 8.24 in the verification environment (see §11), including a
re-run of every finalisation scenario and the server's full test suite against the integrated code.

Spec mapping: FR-02 (XP/rank), FR-05 (live scores persisted), FR-06 (global leaderboard), FR-07 (weekly rankings),
FR-08/FR-09 (categories, admin question management), FR-10 (badges/bonus), NFR-02 (scalability), NFR-04 (durability),
AC-01 (same question set), AC-04 (result recorded once, XP/rank updated), AC-05 (ordered by XP), AC-06 (new question
available to the next match).

---

## 1. Environment facts that shape the design

| Fact | Consequence |
| --- | --- |
| `docker-compose.yml` runs `mongo:7` as a **standalone** (no `--replSet`); `.env.example` defaults `MONGO_URI=mongodb://localhost:27017/skillduels`. | Multi-document **transactions are not available** in the default dev setup (they require a replica set). The finalisation design below therefore relies on single-document atomic updates plus idempotency guards, not on transactions. Transactions may be added later as an optimisation only. |
| Tests use `mongodb-memory-server` (`server/tests/setup/testServer.js`). ✔ verified: binary download + start works in the verification environment (first start ~5 s incl. 80 MB download, later starts ~1 s; cached under `~/.cache/mongodb-binaries`). A single-node `MongoMemoryReplSet` also starts in ~1 s if transactions are ever wanted. | DB-level checks and the Jest suite can run here. |
| Mongoose `^8.9.5` (resolved 8.24.5). | `findOneAndUpdate(..., { new: true })` is fine on 8.x (deprecated in favour of `returnDocument: 'after'` only in 9.x). |
| `server/src/db/connect.js` sets `mongoose.set('strictQuery', true)`. | ✔ verified: with `strictQuery: true` an unknown/typo'd filter path is **silently dropped**, so `Model.deleteMany({ nmae: 'x' })` deletes **every** document. See §8 and finding DB-02. |

---

## 2. Collections

| Collection | Model | Purpose | Written by | Growth |
| --- | --- | --- | --- | --- |
| `users` | `User` | account, role, lifetime `xp`, `stats`, `badges` | auth register, admin role patch, **finalisation** | one per account |
| `categories` | `Category` | skill categories (FR-08) | admin, seed | tens |
| `questions` | `Question` | question bank incl. `correctIndex` | admin, seed | hundreds–thousands |
| `matches` | `Match` | one document per duel: **question snapshot**, players, every accepted answer, final result | engine (`createMatch`, `submitAnswer`), result service | one per match, ~3–6 KB each (7 questions × options + ≤14 answers) |
| `weeklyscores` | `WeeklyScore` | materialised per-user XP per ISO week (FR-07) | finalisation | one per (user, week) that played |

No separate ledger collection is required: `matches.players[].xpEarned` + `matches.weekKey` **is** the XP ledger
(one row per player per match) and `weeklyscores` can be rebuilt from it (§7.4).

---

## 3. Schemas

### 3.1 `users` (`server/src/models/User.js`)

As implemented: `username` (3–20), `usernameLower` (unique), `email` (lowercase, trim, unique), `passwordHash`
(`select: false`), `role ∈ {player, admin}`, `xp` (min 0), `badges: [{ key, earnedAt }]`,
`stats { matchesPlayed, wins, losses, draws, correctAnswers, questionsAnswered, currentWinStreak, bestWinStreak, dailyStreak, lastPlayedAt }`,
timestamps.

**▲ change (idempotent finalisation guard):**

```js
// User.js — add inside userSchema fields
settledMatchIds: { type: [mongoose.Schema.Types.ObjectId], default: [], select: false },
```

A bounded ring (`$push` with `$slice: -20`) of the last matches whose XP/stats were applied to this user. It makes the
per-user finalisation write idempotent without transactions (§5.3). Twenty entries is far more than the retry window
(finalisation is retried within seconds/minutes; a user cannot complete 20 matches in that window). It is `select: false`
so it never reaches `toPublic()`.

Notes
- `unique: true` on a Mongoose path creates an index; it is **not** validation. `authService.register` already maps
  `E11000` → `409` (good) and pre-checks with `findOne({$or:[{email},{usernameLower}]})`, which uses both unique indexes.
- `role` carries `index: true`; a two-value index is near useless but harmless. `email` has both `unique: true` and
  `index: true`; Mongoose builds one index. Both are cosmetic.

### 3.2 `categories` (`Category.js`)

As implemented: `name`, `slug` (unique), `description`, `icon`, `isActive`, timestamps. `questionCount` is computed
(`questionService.activeCountsByCategory()` — one `$group` aggregation), not stored. Correct choice: a stored counter
would need to be kept in sync on every question insert/toggle/delete.

### 3.3 `questions` (`Question.js`)

As implemented: `categoryId` (ref, indexed), `text` (≤500), `options` (2–6), `correctIndex`, `difficulty`,
`explanation`, `timeLimitMs` (5 000–60 000), `isActive`, timestamps. Indexes: `{categoryId:1, isActive:1}`,
`{text:'text'}`.

**▲ change 1 — hide the answer by default** (defence in depth; security checklist item 4):

```js
correctIndex: { type: Number, required: true, min: 0, select: false },
```

Admin code paths that need it add `.select('+correctIndex')` (`GET /admin/questions`, `GET /admin/questions/:id`,
`PUT`), and `toAdmin()` keeps returning it. `questionService.sample()` is an **aggregation**, which ignores `select`
(✔ verified), so match creation is unaffected. The seed uses `updateOne` (unaffected).

**▲ change 2 — replace the unused text index with a uniqueness index.** `$text` is never queried (admin search uses a
case-insensitive regex), so `{text:'text'}` only costs write amplification. The seed upserts by `{categoryId, text}`
and nothing prevents duplicate questions in a category:

```js
questionSchema.index({ categoryId: 1, text: 1 }, { unique: true });   // replaces questionSchema.index({ text: 'text' })
```

Admin create then maps `E11000` → `409 CONFLICT` (same pattern as register).

**▲ change 3 — prefer soft delete.** `DELETE /admin/questions/:id` and `DELETE /admin/categories/:id` hard-delete
(`admin.js:142,249`). Matches keep working because the snapshot is self-contained, but `questionId` references in
historical matches become dangling and `activeCountsByCategory` is the only thing that needs `isActive` anyway.
Recommend `isActive: false` as the default admin "delete", hard delete only behind `?hard=true`. Low priority.

### 3.4 `matches` (`Match.js`)

As implemented:

```
status ∈ {active, finalizing, finished, abandoned}   (indexed)
mode ∈ {queue, room}
categoryId, categoryName                              (name is a snapshot)
questions[]: { questionId, text, options[], correctIndex, difficulty, explanation, timeLimitMs }   ← snapshot
players[2]:  { userId, username, xpBefore, score, correctCount,
               outcome, xpEarned, xpAfter, tierBefore, tierAfter, xpBreakdown[], newBadges[] }     ← filled at finalisation
playerIds[2] (indexed)                                 (duplicate of players[].userId for cheap multikey queries)
answers[]:   { userId, questionIndex, optionIndex, correct, points, timeMs, answeredAt }
winnerId, draw, endReason ∈ {completed, forfeit, abandoned}
startedAt, finishedAt, weekKey (indexed), timestamps
```

This is the right shape: one document per match is the unit of atomicity for everything that happens during play, the
snapshot satisfies AC-01 and isolates running matches from admin edits, and `answers` is bounded (≤ 2 × questions).

**▲ change 1 — hide the snapshot answer key by default** (same reason as 3.3):

```js
// matchQuestionSchema
correctIndex: { type: Number, select: false },
```

✔ verified on Mongoose 8.24: a nested `select: false` is honoured by `find/findById` and re-enabled with
`.select('+questions.correctIndex')`. The engine never reloads the snapshot from Mongo (it keeps `live.questions` from
creation), so only `GET /api/matches/:matchId` (`toReview()` for finished matches) needs `+questions.correctIndex`.

**▲ change 2 — persist the derived per-player stats that a retry cannot recompute** (§5.3):

```js
// playerSchema — add
streakAfter: { win: { type: Number, default: null }, daily: { type: Number, default: null } },
answeredCount: { type: Number, default: 0 },
```

**▲ change 3 — validate invariants once, in the schema:**

```js
matchSchema.pre('validate', function syncPlayers() {
  if (this.players.length !== 2) this.invalidate('players', 'exactly two players required');
  if (String(this.players[0]?.userId) === String(this.players[1]?.userId)) this.invalidate('players', 'players must differ');
  this.playerIds = this.players.map((p) => p.userId);          // never let the two arrays drift
});
```

**▲ change 4 — one live match per user, enforced by the database (safety net behind the in-memory `userMatch` map):**

```js
matchSchema.index(
  { playerIds: 1 },
  { unique: true, partialFilterExpression: { status: 'active' }, name: 'uniq_active_player' },
);
```

✔ verified (mongod 7.0, Mongoose 8.24): a unique **multikey** index rejects a second document sharing any element, the
partial filter releases the slot as soon as `status` leaves `active`, and a `$in` filter is also accepted on 7.0. The
filter deliberately uses only `active` (not `finalizing`) so a match stuck in `finalizing` can never lock a user out.
`engine.createMatch` must map `E11000` on `Match.create` to `ALREADY_IN_MATCH`.

### 3.5 `weeklyscores` (`WeeklyScore.js`)

As implemented: `userId`, `weekKey` (`YYYY-Www`), `xpEarned`, `matchesPlayed`, `wins`, timestamps. Indexes:
`{userId:1, weekKey:1}` unique, `{weekKey:1, xpEarned:-1, wins:-1}`.

**▲ change — idempotency guard + sort-covering index** (§5.3, §6.3):

```js
settledMatchIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
...
weeklyScoreSchema.index({ weekKey: 1, xpEarned: -1, wins: -1, updatedAt: 1 });   // replaces {weekKey, xpEarned, wins}
```

---

## 4. Index catalogue

> All ▲ rows below are in code as of 13:00 UTC: `User.js:48`, `Question.js:36–38`, `Match.js:76–79`, `WeeklyScore.js:18–19`.

| Collection | Index | Status | Serves |
| --- | --- | --- | --- |
| users | `{usernameLower:1}` unique | as-is | register pre-check, login by username |
| users | `{email:1}` unique | as-is | register, login, admin bootstrap |
| users | `{xp:-1, 'stats.wins':-1, createdAt:1}` | as-is ✔ | global leaderboard page (IXSCAN→FETCH→LIMIT, 50 keys for 50 rows); `positionOf` `$or` count (index-only, 0 docs, 19 ms at 50 k users) |
| users | `{role:1}` | as-is (cosmetic) | — |
| categories | `{slug:1}` unique, `{isActive:1}` | as-is | admin slug clash, player list |
| questions | `{categoryId:1, isActive:1}` | as-is | `sample()` `$match`, `activeCount`, admin filter |
| questions | `{categoryId:1}` (from `index: true`) | redundant prefix of the above; harmless | — |
| questions | `{text:'text'}` | **▲ drop** (never queried) | — |
| questions | `{categoryId:1, text:1}` unique | **▲ add** | seed upsert O(log n), duplicate prevention |
| matches | `{status:1}` | as-is | admin stats counts, boot sweep |
| matches | `{playerIds:1}` (from `index: true`) | redundant prefix; harmless | — |
| matches | `{playerIds:1, createdAt:-1}` | **▲ replace** with `{playerIds:1, finishedAt:-1}` | profile history: as-is the sort `{finishedAt:-1, createdAt:-1}` is **not** index-provided → IXSCAN→FETCH→**SORT** over all of the user's matches (✔ 500 docs for a 20-row page); with the new index and `sort({finishedAt:-1})` it is 20 keys |
| matches | `{status:1, finishedAt:-1}` | as-is | recovery sweeps (`finalizing` / `active`), admin finished count |
| matches | `{weekKey:1}` | as-is | weekly rebuild aggregation (§7.4) |
| matches | `{playerIds:1}` unique partial `{status:'active'}` | **▲ add** | one live match per user |
| weeklyscores | `{userId:1, weekKey:1}` unique | as-is | upsert target, `weeklyFor`, `me` lookup |
| weeklyscores | `{weekKey:1, xpEarned:-1, wins:-1}` | **▲ replace** with `{weekKey:1, xpEarned:-1, wins:-1, updatedAt:1}` | weekly leaderboard: as-is the query sorts by `{xpEarned:-1, wins:-1, updatedAt:1}` and `updatedAt` is not in the index → blocking SORT over **every row of the week** (✔ 22 500 keys+docs for a 50-row page, 53 ms); with the extended index: 50 keys, no SORT |

Deterministic pagination: both leaderboards sort on keys that can tie (`createdAt` ties when the seed inserts users in
the same millisecond; `updatedAt` ties when two weekly rows are upserted in one finalisation). Add `_id: 1` (global) /
`userId: 1` (weekly) as the final sort key **and** as the last index key to make page boundaries stable. Low priority.

---

## 5. Write paths

### 5.1 Match creation and the question snapshot (AC-01, AC-06)

`engine.createMatch()` → `questionService.sample(categoryId, n)`:

```js
Question.aggregate([{ $match: { categoryId, isActive: true } }, { $sample: { size: n } }])
```

- Server-authoritative: the client never chooses or receives the set before the server has persisted it. Both players
  get the same ordered array from `Match.create({ questions })`.
- AC-06 holds because the sample is taken **per match** from the live collection; there is no in-memory question cache.
  Admin edits/deactivations are visible to the next `createMatch`; running matches are isolated by the snapshot.
- Strategy: when `$sample` is **not** the first stage (our case) MongoDB reads the documents output by the preceding
  `$match` and performs a random sort to pick `N`, so each document appears at most once; the pseudo-random-cursor
  strategy is used only when `$sample` is first, `N` < 5 % of the collection and the collection has > 100 documents
  ([MongoDB `$sample` reference](https://www.mongodb.com/docs/manual/reference/operator/aggregation/sample/)). Older
  releases documented that the cursor strategy may return a document more than once — if anyone moves `$sample` to the
  first stage for speed, dedupe by `_id` defensively.
- Cost: random sort over the category's active questions, O(k log n). Fine to ~100 k questions per category; beyond that
  use a `rand: Number` field with index `{categoryId:1, isActive:1, rand:1}` and a `rand ≥ Math.random()` range read.
- Fewer than `MATCH_QUESTION_COUNT` active questions → shorter match (contract §3.5.1); zero → `NO_QUESTIONS`.
- Option order is stored as shown to **both** players; `correctIndex` is relative to that stored order. Do not shuffle
  per player.

### 5.2 Answer persistence (FR-05, NFR-04, AC-02)

`engine.submitAnswer()` persists each accepted answer **before** acking, with a single atomic update (engine.js:321):

```js
Match.updateOne(
  { _id, status: 'active', answers: { $not: { $elemMatch: { userId, questionIndex } } } },
  { $push: { answers: {...} }, $inc: { 'players.$[p].score': points, 'players.$[p].correctCount': correct ? 1 : 0 } },
  { arrayFilters: [{ 'p.userId': userId }] },
);
```

✔ verified: the `$not/$elemMatch` guard admits exactly one of 10 concurrent duplicate submissions; non-participants and
wrong question indexes match 0 documents; `arrayFilters` targets the right player without the positional-`$` ambiguity.
Scores are never read-modify-written, so concurrent answers from both players cannot clobber each other.

**▲ change — check the result.** The write's `matchedCount` is ignored. If the match was already claimed by
finalisation (`status: 'finalizing'`), the update matches 0 documents, the in-memory score is incremented and the client
is acked `accepted: true`, but the answer never reaches Mongo; `finalize()` then computes the result from the database
copy, so the player's displayed score silently drops. The window is only the forfeit path (reveal lasts ≥ 3 s on the
timer path) or `MATCH_REVEAL_MS=0`, but the fix is three lines:

```js
const res = await Match.updateOne(...);
if (res.matchedCount === 0) { /* roll back in-memory exactly like the catch block */ throw socketError('QUESTION_CLOSED', 'Match already closing'); }
```

### 5.3 Finalisation: exactly-once XP, stats, badges and weekly XP (AC-04, FR-02, FR-07, FR-10)

#### State machine

```
active ──claim (CAS)──▶ finalizing ──compute+persist result──▶ finalizing ──apply to users (idempotent)──▶ finished
  │                                                                                 ▲
  └──boot sweep (no engine state)──▶ abandoned                     boot/periodic sweep resumes from here
```

The claim is a compare-and-set on the match document:

```js
Match.findOneAndUpdate({ _id, status: 'active' }, { $set: { status: 'finalizing', endReason, finishedAt } }, { new: true })
```

✔ verified: three concurrent finishers → exactly one gets the document; the others see `null`.
`resultService.finalize()` does this (resultService.js:35–39). The steps below are implemented in
`server/src/game/resultService.js` (integrated 13:00 UTC from the verified drop-in, plus the server's participation gate)
and were re-verified against the integrated code (§11). The design:

#### Step 1 — claim (unchanged)

Only the winner of the CAS continues. Other callers wait **bounded** (≤ 20 × 250 ms) for `status` to leave `finalizing`
and then return the stored result, or `null` with a logged warning. They never spin forever and never take over inline.

#### Participation gate (server addition, verified)

Before computing, `settle()` counts accepted answers per player. If **nobody** answered, the match is closed as
`abandoned` (no XP, no stats, no weekly row) with a single `updateOne({ _id, status: 'finalizing' })` — this closes the
"open two tabs and leave during the countdown" XP faucet. A player with zero answers in a match the opponent did play
gets the outcome on their record (`matchesPlayed`, `wins/losses/draws`, win streak) but **no XP, badges, daily-streak
credit, `lastPlayedAt` or weekly row**; the decision is persisted as `players[].participated` on the Match so a resumed
finalisation makes the same choice. ✔ verified incl. crash between the two user writes (`participation-gate.scenario.js`).

#### Step 2 — compute once, persist before touching any user

All per-player values that depend on the user's **pre-match** state (daily streak, `daily_first`, win streak, `xpBefore`,
badges) are computed from a single read of both users and written to the Match **before** any user write, guarded so it
happens once:

```js
const computed = await Match.findOneAndUpdate(
  { _id, status: 'finalizing', 'players.outcome': null },          // nobody has computed yet
  { $set: { players: computedPlayers, winnerId, draw, weekKey } }, // outcome, xpEarned, xpBreakdown, newBadges, streakAfter, answeredCount, tiers, xpAfter
  { new: true },
);
const match = computed || (await Match.findById(_id));             // lost the race → use the persisted computation
```

A retry (crash, thrown error, second process) therefore **reuses** the persisted numbers instead of recomputing from a
user document that may already contain this match's effects (which would change `isFirstToday`/`dailyStreak` and award
different XP on the retry).

#### Step 3 — apply to each user, idempotent per (user, match)

```js
const r = await User.updateOne(
  { _id: p.userId, settledMatchIds: { $ne: match._id } },
  {
    $inc: { xp: p.xpEarned, 'stats.matchesPlayed': 1, 'stats.wins': w, 'stats.losses': l, 'stats.draws': d,
            'stats.correctAnswers': p.correctCount, 'stats.questionsAnswered': p.answeredCount },
    $set: { 'stats.currentWinStreak': p.streakAfter.win, 'stats.dailyStreak': p.streakAfter.daily, 'stats.lastPlayedAt': match.finishedAt },
    $max: { 'stats.bestWinStreak': p.streakAfter.win },
    $push: { settledMatchIds: { $each: [match._id], $slice: -20 },
             ...(p.newBadges.length ? { badges: { $each: p.newBadges.map((k) => badgeDoc(k, match.finishedAt)) } } : {}) },
  },
);
// r.matchedCount === 0  ⇒ already applied by an earlier attempt — correct, continue
```

✔ verified pattern (`$ne` guard + `$push $slice`): first call `modifiedCount 1`, replay `modifiedCount 0`, totals
unchanged. Counters use `$inc` (commutative — no lost update if anything else touches `stats`), derived values use
`$set`/`$max`. Badges ride on the same guard, so they can never be pushed twice.

Weekly, same idea (two statements because an upsert cannot carry a `$ne` guard on the same document):

```js
await WeeklyScore.updateOne({ userId, weekKey }, { $setOnInsert: { xpEarned: 0, matchesPlayed: 0, wins: 0, settledMatchIds: [] } }, { upsert: true })
  .catch((e) => { if (e.code !== 11000) throw e; });            // concurrent upsert race on the unique index
await WeeklyScore.updateOne(
  { userId, weekKey, settledMatchIds: { $ne: match._id } },
  { $inc: { xpEarned: p.xpEarned, matchesPlayed: 1, wins: w }, $push: { settledMatchIds: { $each: [match._id], $slice: -50 } } },
);
```

#### Step 4 — commit

```js
await Match.updateOne({ _id, status: 'finalizing' }, { $set: { status: 'finished' } });
```

Only after both users and both weekly rows are applied. A crash at any point leaves the match in `finalizing` with a
fully persisted computation and partially applied users; re-running Steps 2–4 is a no-op for anything already applied.

#### Recovery

```js
async function recoverStale(now = Date.now()) {
  const stuck = await Match.find({ status: 'finalizing' }).select('_id').lean();
  for (const m of stuck) await resume(m._id).catch((err) => logger.error(`resume ${m._id} failed`, err));
  const res = await Match.updateMany({ status: 'active' },
    { $set: { status: 'abandoned', endReason: 'abandoned', finishedAt: new Date(now) } });
  return { resumed: stuck.length, abandoned: res.modifiedCount };
}
```

- **Boot:** `server.js:48` already runs the sweep after `connectDb` and before `listen` (correct order). Replace
  `abandonStale` with `recoverStale` so `finalizing` matches are **completed**, not voided — today they are flipped to
  `abandoned` even though XP may already have been applied to one or both users (finding DB-01).
- **Periodic (same process):** every 60 s, `Match.find({ status: 'finalizing', updatedAt: { $lt: now - 30 s } })` →
  `resume`. This covers the case where `finalize` threw mid-way (e.g. a transient Mongo error) and the engine's
  `catch` emitted `match:finished` with `result: null`. Uses the existing `{status:1, finishedAt:-1}` index.
- `abandoned` is only for `active` matches whose engine state died with the process — no XP, as the contract says.

#### Why not transactions

They would make Steps 2–4 trivially atomic, but the default `MONGO_URI` is a standalone `mongod` where
`startSession().withTransaction()` fails with "Transaction numbers are only allowed on a replica set member". The design
above is correct on standalone, replica set and Atlas alike. If the team later guarantees a replica set, wrap Steps 2–4
in `session.withTransaction` for speed — keep the guards; they cost nothing and protect against bypass paths.

### 5.4 Admin writes

- Category/question create, update, toggle: single-document writes; unique indexes provide the conflict detection
  (`E11000 → 409`). Category name clash uses a case-insensitive regex (`admin.js:110`) — fine at tens of categories.
- Deletes: see §3.3 change 3 (soft delete). `DELETE /admin/categories/:id` cascades `Question.deleteMany` — keep the
  cascade but prefer `updateMany({categoryId}, {$set:{isActive:false}})` and `category.isActive=false`.
- Role patch uses `findByIdAndUpdate` without `runValidators`; the route validates the enum itself, so this is fine.

---

## 6. Read paths

### 6.1 Global leaderboard (FR-06, AC-05) — `leaderboardService.global`

`User.find({}, {username, xp, stats, createdAt}).sort({xp:-1, 'stats.wins':-1, createdAt:1}).skip().limit()` plus
`User.countDocuments()`. ✔ IXSCAN→FETCH→LIMIT, 50 keys for 50 rows. Total order = index order, so `position = skip+i+1`
is consistent with `positionOf()`.

### 6.2 Rank position (FR-02) — `leaderboardService.positionOf`

`1 + countDocuments({$or:[{xp>me}, {xp=me, wins>me}, {xp=me, wins=me, createdAt<me}]})`. ✔ three IXSCANs merged by
OR, 0 documents fetched, 19 ms at 50 k users. Cost is O(rank) index keys: ✔ worst case 200 k users → 200 001 keys,
88 ms. Acceptable to roughly 1 M users; beyond that cache positions for the top N and show "top X %" for the tail, or
snapshot positions on a schedule.

### 6.3 Weekly leaderboard (FR-07) — `leaderboardService.weekly`

`WeeklyScore.find({weekKey}).sort({xpEarned:-1, wins:-1, updatedAt:1}).skip().limit().populate('userId','username xp')`.
Needs the extended index (§4) to avoid the blocking SORT. `populate` is a single `$in` query (not N+1). The `me`
position uses the same three-branch `$or` as 6.2 (consistent).

### 6.4 Profile and history — `profile.js`

`Match.find({playerIds, status:{$in:[finished,abandoned]}}).sort({finishedAt:-1, createdAt:-1})`. Needs
`{playerIds:1, finishedAt:-1}` and a single-key sort (§4). `GET /api/matches/:matchId` loads one document by `_id`.

### 6.5 Pagination

Offset (`skip/limit`, max 100) is what the contract specifies and is fine for the prototype. ✔ measured at 200 k users:
`skip(100000).limit(50)` examines 100 050 keys (54 ms) vs 50 keys (0 ms) for keyset
`{ $or: [{xp:{$lt:last.xp}}, {xp:last.xp, _id:{$gt:last._id}}] }` on the same index. Offer `?after=<cursor>` later if
deep pages matter; keep `page` for the UI.

---

## 7. Weekly rankings — UTC boundaries (FR-07)

### 7.1 Definition

A **week** is an ISO-8601 week in UTC: Monday 00:00:00.000Z through Sunday 23:59:59.999Z. The key is `YYYY-Www`
using the **ISO year** (the year of that week's Thursday), so the days around New Year belong to week 52/53 of the old
year or week 1 of the new year, never to a partial week. A match's XP counts toward the week of its **`finishedAt`**
(server clock at finalisation), not its start.

### 7.2 Implementation — `server/src/utils/time.js` ✔ verified

`weekBounds(date)` uses only `getUTC*`/`Date.UTC` (never local-time getters, so `TZ` cannot affect it). Edge cases run
against the actual function:

| Input (UTC) | weekKey | weekStart | weekEnd |
| --- | --- | --- | --- |
| 2026-10-06T05:21:00Z (Tue) | 2026-W41 | 2026-10-05T00:00:00.000Z | 2026-10-11T23:59:59.999Z |
| 2026-10-05T00:00:00.000Z (Mon, first ms) | 2026-W41 | 2026-10-05 | 2026-10-11 |
| 2026-10-04T23:59:59.999Z (Sun, last ms) | 2026-W40 | 2026-09-28 | 2026-10-04 |
| 2027-01-01T00:00:00Z (Fri) | **2026-W53** | 2026-12-28 | 2027-01-03 |
| 2021-01-03T12:00:00Z (Sun) | **2020-W53** | 2020-12-28 | 2021-01-03 |
| 2024-12-30T00:00:00Z (Mon) | **2025-W01** | 2024-12-30 | 2025-01-05 |
| 2024-02-29T12:00:00Z (leap day) | 2024-W09 | 2024-02-26 | 2024-03-03 |

Daily helpers `utcDayKey` / `dayDiff` are also UTC-only (`dayDiff(2026-10-05T23:59Z → 2026-10-06T00:01Z) = 1`), so the
daily streak and `daily_first` bonus roll over at 00:00Z. Lift these cases into `server/tests` as unit tests.

### 7.3 No reset job

Nothing is reset at the boundary. `weekly()` computes `weekBounds(now)` per request and reads that key; last week's
rows remain for history. Optional: `GET /api/leaderboard/weekly?week=2026-W40` for past weeks (validate `^\d{4}-W\d{2}$`).

### 7.4 Rebuild from the ledger

Because every finished match carries `weekKey` and `players[].xpEarned`, `weeklyscores` is derivable:

```js
Match.aggregate([
  { $match: { weekKey, status: 'finished' } },
  { $unwind: '$players' },
  { $group: { _id: '$players.userId', xpEarned: { $sum: '$players.xpEarned' }, matchesPlayed: { $sum: 1 },
              wins: { $sum: { $cond: [{ $eq: ['$players.outcome', 'win'] }, 1, 0] } } } },
]);
```

Ship it as `npm run db:rebuild-weekly -- 2026-W41` (bulk `replaceOne` upserts). It is the repair path if the guarded
writes are ever bypassed, and the audit that proves the materialised board matches the ledger.

### 7.5 Seeded XP

`seed.js` sets demo users' lifetime `xp`/`stats` directly; it creates **no** matches and **no** weekly rows. The global
board is populated on first boot, the weekly board is empty until real matches finish. State this in the README.

---

## 8. Connection, indexes, driver settings

| Topic | Current | Recommendation |
| --- | --- | --- |
| `strictQuery` | `true` (connect.js:5) | **▲ `false`** (the default since Mongoose 7) or `'throw'`. The Mongoose guide states that with `strictQuery: true` "Mongoose silently removes the path from the filter, so the query may match more documents than intended", with `false` the query "typically matches no documents", and with `'throw'` it throws a `StrictModeError` ([Mongoose schema guide](https://mongoosejs.com/docs/guide.html)). ✔ verified: with `true`, `deleteMany({ nmae: 'zzz' })` removed all documents; with `'throw'` the same call throws `Path "nmae" is not in schema`. Run the suite once with `'throw'` to shake out any unknown-path filters. |
| Index creation | implicit `autoIndex` (background on model compile) | **▲** after `connectDb`, `await Promise.all(Object.values(mongoose.models).map((m) => m.init()))` so unique constraints exist before the first request (matters for the in-memory test database, which starts empty on every run). In production set `autoIndex: !config.isProd` and run `npm run db:indexes` (`Model.syncIndexes()` per model) at deploy; `syncIndexes` also **drops** indexes no longer declared (the `text` index). The Mongoose guide recommends disabling automatic index builds in production "since index creation can cause a significant performance impact" ([Mongoose schema guide](https://mongoosejs.com/docs/guide.html)). |
| Index build vs. boot sweep (DB-13) | `connect.js:13` awaits `init()` **before** `server.js:48` sweeps | **▲ open.** On a database that predates the two unique indexes and contains a violation (two `active` matches for one user after a crash; duplicate question text in a category) `init()` rejects with `E11000 … Index build failed`, `createServer()` throws and the sweep that would clear the `active` duplicates never runs. ✔ reproduced (`init-order.probe.js`); the five live dev databases are clean today. Fix: abandon `active` matches with a raw `updateMany` before the `init()` loop, and/or `Promise.allSettled` + log per-model index failures instead of refusing to boot. |
| Retryable writes | driver default `retryWrites=true` | Keep. On a replica set the driver retries once on network error with exactly-once semantics for `updateOne/$inc`; on standalone it is a no-op. The idempotency guards make a double application impossible either way. |
| Pool / timeouts | `serverSelectionTimeoutMS: 8000` | Add `maxPoolSize` (default 100 is fine for one process), and `maxTimeMS(2000)` on leaderboard/history queries so a slow query cannot pin a request. |
| Health | `/api/health` reports `dbState()` | Good. Also expose `readyState` transitions in logs (already does). |
| Document growth | `answers` ≤ 14 entries, `settledMatchIds` ≤ 20/50 | Bounded by construction; nothing approaches the 16 MB limit. |

---

## 9. Scalability limitations and the production path (NFR-02)

| # | Limitation (as designed) | Impact | Production path |
| --- | --- | --- | --- |
| S-1 | Live match state, timers, queue and rooms are **process memory**; Mongo is the durable record. | Second server instance cannot see the first one's matches; restart abandons live matches (contract §3.5.7). | Persist `phase`, `questionIndex`, `phaseEndsAt` on the Match on every phase change (one `$set`), resume timers on boot instead of abandoning; Socket.IO Redis adapter + sticky sessions; a `matchOwner`/`leaseUntil` field so exactly one instance drives a match. |
| S-2 | Rank position is an O(rank) index count. | ~90 ms at 200 k users for the last-ranked user; ~0.5 s at 1 M. | Cache top-N positions in memory/Redis for 10–30 s; show bucketed rank for the tail. |
| S-3 | Offset pagination. | `skip(100000)` reads 100 k index keys. | Keyset cursor (§6.5). |
| S-4 | `$sample` after `$match` is a random sort over the category. | Negligible below 100 k questions/category. | `rand` field + range read. |
| S-5 | `weeklyscores` rows accumulate forever (one per user-week). | 10 k weekly actives → 520 k rows/yr, ~100 B each. | Fine for years; optional TTL after 52 weeks via `expireAfterSeconds` on `createdAt`. |
| S-6 | `matches` grows one document per match (~4 KB). | 1 M matches ≈ 4 GB. | Archive `finished` matches older than N months to cold storage or trim `answers`/`questions` snapshots after 90 days (keep `players`, `result`). |
| S-7 | Two writes per answer (one per player) + ~8 writes per finalisation. | 500 concurrent matches ≈ 70 writes/s during play — trivial for one `mongod`. | Nothing needed until thousands of concurrent matches. |
| S-8 | No transactions (standalone). | Already handled by the idempotent design. | Replica set unlocks transactions and `w: 'majority'` durability. |

---

## 10. Checklist for the server maintainers

- [x] DB-01 Resumable, idempotent finalisation (§5.3) — integrated and re-verified (recovery + participation-gate scenarios).
- [x] DB-02 `strictQuery: 'throw'` — `connect.js:6`.
- [x] DB-03 Bounded wait (20 × 250 ms, returns `null`; sweep resumes).
- [x] DB-04 `recoverStale` on boot + 60 s periodic sweep — `server.js:48–59`, cleared in `close()`.
- [x] DB-05 Weekly index `{weekKey, xpEarned:-1, wins:-1, updatedAt:1, userId:1}` — `WeeklyScore.js:19`.
- [x] DB-06 History index `{playerIds:1, finishedAt:-1}` + `sort({finishedAt:-1})` — `Match.js:76`, `profile.js:15,44`.
- [x] DB-07 `select: false` on both answer keys; opt-ins at `admin.js:169,180`, `matches.js:16`.
- [x] DB-08 `matchedCount` checked → rollback + `MATCH_NOT_ACTIVE` — `engine.js:344–347` (document the code in CONTRACT).
- [x] DB-09 `Model.init()` awaited — `connect.js:13`. Residual (LOW): `autoIndex: false` + `syncIndexes` script for a real production database.
- [x] DB-10 `one_active_match_per_user` partial unique index — `Match.js:79`; `E11000 → ALREADY_IN_MATCH` — `engine.js:155`.
- [x] DB-11 unique `{categoryId:1, text:1}` + 409 on duplicate — `Question.js:38`, `admin.js:198`. Soft delete remains a product decision (Q3).
- [x] DB-12 `_id`/`userId` tie-breaks in sorts and indexes. Optional: week-boundary unit tests (§7.2), `db:rebuild-weekly` (§7.4).
- [ ] **DB-13** Boot ordering: sweep (or tolerate index-build failure) before/around `Model.init()` — `connect.js:13` vs `server.js:48` (§8).

---

## 11. Verification log

All runs in the verification environment against `mongod` 7.0.14 (`mongodb-memory-server`), Node 20.20, Mongoose 8.24.5 (the server's declared range)
and 9.11 (behaviour identical for everything above except the `new:` deprecation notice).

| Check | Result |
| --- | --- |
| `MongoMemoryServer.create()` standalone / `MongoMemoryReplSet` 1 node | up in 4.7 s (incl. download) / 1.0 s; transaction commit OK on the replica set |
| Partial unique multikey index on `playerIds` with `{status:'active'}` and with `{status:{$in:[…]}}` | second live match → `E11000`; allowed after status change |
| Nested `select:false` on `questions.correctIndex` | hidden by default, returned with `+questions.correctIndex`, visible to `aggregate` |
| Answer write guard (`$not/$elemMatch` + `arrayFilters`) | 1 of 10 concurrent duplicates accepted; non-participant / wrong index / expired deadline → 0 matched |
| CAS finish + XP, 3 concurrent callers | exactly one awarded; `users.xp`, 2 ledger rows, 2 weekly rows |
| `$ne settledMatchIds` + `$push $slice` guard (user and weekly) | first `modifiedCount 1`, replay `0`, totals unchanged |
| Upsert race (5 concurrent `$inc` upserts, unique index) | 1 row, correct total, no error in this run (guard the `E11000` anyway) |
| `strictQuery: true` with unknown path | `find` returned all docs; `deleteMany` deleted all docs. `'throw'` throws; `false` matches nothing |
| `findOne({_id: undefined})` / `({name: undefined})` | 0 results (no accidental match-all) |
| Finaliser `doc.save()` after another writer bumped `__v` via `save()` | `VersionError` — not triggered by the current engine (it uses `updateOne`), noted as a hazard if that changes |
| Global board page 1 / position `$or` count (50 k users) | IXSCAN→FETCH→LIMIT 50 keys / index-only OR, 0 docs, 19 ms |
| Rank worst case (200 k users) | COUNT_SCAN 200 001 keys, 0 docs, 88 ms |
| Offset `skip(100000)` vs keyset at same depth | 100 050 keys, 54 ms vs 50 keys, 0 ms |
| Weekly board as-is vs extended index (22 500 rows in week) | IXSCAN→FETCH→SORT 22 500 keys+docs, 53 ms vs IXSCAN→FETCH→LIMIT 50 keys |
| History as-is vs `{playerIds, finishedAt}` (500 matches/user) | SORT over 500 docs vs 20 keys |
| `weekBounds` edge cases (§7.2) | all as expected |
| **Integrated code (13:00 UTC, `resultService.js` md5 46117f01)** — `finalisation.scenario.js` | all pass: 125/45 XP happy path, replay no-op, 3 concurrent → once, crash-after-player-1 → `recoverStale` resumes once, claim-only crash recovers, dead-process `active` → abandoned, `user.xp == seed + ledger`, weekly == rebuild |
| Integrated code — `participation-gate.scenario.js` | nobody answered → abandoned/0 XP; one-sided → idle player 0 XP, no daily credit, no weekly row; crash between user writes → durable `participated`, resumed once; periodic mode leaves `active` alone |
| Integrated code — server suite (`npm test` on a copy) | Jest 19/19, `node --test` 81/81 (run log kept outside the repository) |
| `init()` before sweep with pre-index violations (`init-order.probe.js`) | `connectDb` rejected (`E11000 … Index build failed`), indexes not created, `active` duplicates remain → DB-13 |
| Live dev databases, read-only (`devdb-dupcheck.readonly.js`) | 27017 ×4 + 27018 ×1: 0 duplicate question groups, 0 users with two `active` matches, 0 `active/finalizing` leftovers |
