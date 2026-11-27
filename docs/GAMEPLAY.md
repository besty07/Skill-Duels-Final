# SkillDuels — Gameplay Rules & Invariants

**Scope:** the *rules* of a duel — who owns the clock,
how points/XP/badges/streaks/weekly rankings are computed, what happens on disconnect,
reconnect, leave, server restart, and which invariants the match engine must hold under
concurrency. This document refines `docs/CONTRACT.md` §3.4–§3.5 (payload shapes and event
names are defined there and are **not** repeated here). Where this document and the contract
disagree, the disagreement is listed in §10 as a proposed amendment; until the server maintainers accept an
amendment, `docs/CONTRACT.md` v1.0 governs.

Spec references: FR-03 (two-player match), FR-04 (countdown per question), FR-05 (live
scores), FR-02/FR-06/FR-07 (XP, rank, global + weekly rankings), FR-10 (badges and bonus for
consistent participation), NFR-04 (persist so work is not lost on disconnect), AC-01..AC-05.

---

## 1. Vocabulary

| Term | Meaning |
| --- | --- |
| **Match** | One duel between exactly two distinct users over an ordered, snapshotted question set. |
| **Phase** | `countdown` → (`question` → `reveal`) × N → `finished`. Server-owned. |
| **Accepted answer** | An answer the server recorded for `(matchId, userId, questionIndex)`. At most one per tuple. |
| **Participated** | A player *participated* in a match iff they have ≥ 1 accepted answer in it. |
| **Counted match** | A match finalised with `status: finished` (`endReason: completed` or `forfeit`). Counted matches update stats. `abandoned` matches are void and update nothing. |
| **Server time** | `Date.now()` on the server. The only clock that matters for rules. |
| **UTC day** | `YYYY-MM-DD` of a server timestamp in UTC. Used for daily streaks. |
| **ISO week** | Monday 00:00:00.000 UTC → Sunday 23:59:59.999 UTC; key `YYYY-Www`. Used for weekly rankings. |

---

## 2. Timer authority (FR-04, AC-03)

**T-1. The server owns every clock.** Each phase has `phaseStartedAt` and `phaseEndsAt`
(server time). The server arms exactly one `setTimeout` per match for the current phase and
advances the phase when it fires. The client countdown is **display only**; it must never
emit an "I timed out" event and the server must not have a handler for one.

**T-2. Clients derive time from the server.** `offset = serverTime - Date.now()` sampled
from any payload (`session:ready`, `match:state`, `match:score`, `ping:time`). Remaining
time shown = `phaseEndsAt - (Date.now() + offset)`, clamped at 0. Clients disable answer
controls locally at 0 but the server decision is final.

**T-3. Question open interval is half-open:** an answer is *in time* iff, at the moment the
server handler runs, `match.phase === 'question'` **and** `payload.questionIndex ===
match.questionIndex`. There is no latency allowance for the client. The engine additionally
rejects an answer whose `receivedAt > endsAt + 150 ms` even if its own timer has not fired
yet (`DEADLINE_GRACE_MS`, `server/src/game/engine.js:17,289`) — this is a *defensive bound on
timer lag*, not a grace period for players; such answers are clamped to `timeMs = timeLimitMs`
(100 points if correct). Latency disadvantages the slower connection; accepted and documented.

**T-4. Timing of an answer:** `receivedAt = Date.now()` taken once at handler entry.
`timeMs = clamp(receivedAt - question.startedAt, 0, timeLimitMs)`. `remainingMs =
timeLimitMs - timeMs`.

**T-5. Early close.** When both players have an accepted answer for the current question,
the server cancels the question timer and enters `reveal` immediately (`phaseStartedAt =
now`). A question-timer callback that fires after an early close must be a no-op (see §8,
RC-4).

**T-6. Per-question duration** is the snapshotted `question.timeLimitMs` (5 000–60 000 ms,
default `MATCH_QUESTION_MS` = 15 000). `reveal` lasts `MATCH_REVEAL_MS` (3 000); the initial
`countdown` lasts `MATCH_COUNTDOWN_MS` (3 000). These are read when the match is created and
frozen on the match; changing env mid-process must not affect running matches.

**T-7. Timers keep running when nobody is connected.** The match always reaches `finished`
within `countdown + Σ(timeLimitMs + reveal)` of its start (≈ 2 min 10 s for 7 × 15 s). No
idle-abandon timer is required because of this bound.

**T-8. Clock monotonicity.** Phase transitions use the `now` captured at the start of the
transition for *both* `phaseStartedAt` and the persisted record; never call `Date.now()`
twice for one logical instant.

---

## 3. Question set & scoring (AC-01, FR-05, AC-02)

**Q-1. Snapshot at creation.** The server samples `MATCH_QUESTION_COUNT` (default 7; fewer if
the category has fewer *active* questions; at least 1, else `NO_QUESTIONS`) active questions
from the live `Question` collection **at match creation** and copies `text, options,
correctIndex, difficulty, explanation, timeLimitMs` into the `Match` document. Both players
receive the same ordered set; admin edits/deletes after creation do not affect the match
(AC-01, AC-06). Options are **not** shuffled in v1; if a later version shuffles, the shuffled
order must live in the snapshot so both players see the identical order.

**Q-2. One accepted answer per `(matchId, userId, questionIndex)`.** The first answer that
passes T-3 is final. Later answers for the same tuple are acknowledged `accepted: false,
duplicate: true` with the *original* `correct/points`; they are never re-scored and never
re-broadcast.

**Q-3. Points per question** (integers, server computed):

```
correct  → points = 100 + round(50 * remainingMs / timeLimitMs)   // 100..150
wrong    → 0
no answer→ 0 (no record is created; the player simply has no answer for that index)
```

Max match score = `150 × questionCount`. `score` and `correctCount` are the only live
per-player counters; they are broadcast in `match:score` to **both** players immediately
after persistence (AC-02).

**Q-4. Correct index secrecy.** `correctIndex` leaves the server only inside `reveal` (for the
current question) and in `GET /api/matches/:id.review` for a *finished* match. The
`match:answer` ack reveals only `correct: boolean` for the caller's own answer.

---

## 4. Outcome, tie & forfeit

**O-1. Outcome at finalisation** (`endReason: completed`):

| Condition | `winnerId` | `draw` | outcomes |
| --- | --- | --- | --- |
| `scoreA > scoreB` | A | false | A `win`, B `loss` |
| `scoreA < scoreB` | B | false | B `win`, A `loss` |
| `scoreA === scoreB` | `null` | true | both `draw` |

**O-2. A tie stands.** There is **no** tiebreak on `correctCount`, total `timeMs`, or
anything else. Equal scores ⇒ draw. (Rationale: score already encodes speed; a secondary
tiebreak creates a hidden rule the UI does not show.)

**O-3. Forfeit** (`match:leave` on an active match, any phase):

- The leaver's outcome is `loss`, the opponent's is `win`, `endReason: forfeit`,
  `winnerId = opponent`, `draw: false` — **regardless of current scores**.
- Finalisation happens immediately; remaining questions are never asked. `score` and
  `correctCount` are frozen as they stand.
- Two `match:leave` calls racing: the first to pass the atomic transition (§8, RC-5) is the
  leaver; the second is a no-op.
- `match:leave` is **idempotent**: on a match that is no longer active the ack is
  `{ ok: true, left: true, alreadyFinished: true }` (as built, `engine.js:348`; CONTRACT §3.2
  lists `MATCH_NOT_ACTIVE` — the client tolerates both, see §10 A-9). From a user who is not a
  participant → `NOT_PARTICIPANT`; for a match no longer in memory → `MATCH_NOT_FOUND`.

**O-4. Abandoned (void).** `status: abandoned`, `endReason: abandoned`, `winnerId: null`,
`draw: false`, no `outcome` is meaningful, **no XP, no stats, no streak, no badge** changes
for either player. Triggered by: (a) server boot finding `status: active` matches (CONTRACT
§3.5.7; `resultService.recoverStale`); (b) a match that ends — by timer **or by
`match:leave`** — with **zero accepted answers from both players** (nobody participated;
`resultService.settle` participation gate, §10 A-1). Case (b) means a leave during the
countdown is recorded as `abandoned`, not `forfeit`, and nobody's stats move.

---

## 5. XP, rank & tier (FR-02, AC-04, AC-05)

**X-1. XP is a lifetime, monotonic non-decreasing integer** on `User.xp`. Nothing ever
subtracts XP. Admin edits to XP are out of scope for v1.

**X-2. Per-player XP for a counted match** is the sum of the contract table rows that apply
(`win 50 | draw 30 | loss 15`, `correct 10×correctCount`, `perfect 25`, `daily_first 20`,
`daily_streak 5×min(dailyStreak,6)`), with these precise conditions:

| key | awarded when | notes |
| --- | --- | --- |
| `win` / `draw` / `loss` | by outcome (O-1/O-3) | exactly one of the three |
| `correct` | `correctCount > 0` | `10 × correctCount`; label "N correct answers" |
| `perfect` | `correctCount === match.questionCount && questionCount ≥ 3` | `questionCount` is the full snapshot size, so a forfeit can never be perfect |
| `daily_first` | this is the player's first counted match of the current UTC day (`utcDay(lastPlayedAt) !== utcDay(finishedAt)` *before* the update) | once per UTC day |
| `daily_streak` | awarded **only together with `daily_first`** and only if the *updated* `dailyStreak ≥ 2` | `5 × min(dailyStreak, 6)` ⇒ 10..30; see §10 A-3 |

`xpEarned = Σ rows`; `xpBefore` is read inside the finalisation, `xpAfter = xpBefore +
xpEarned`. `xpBreakdown` lists exactly the rows that applied (no zero rows).

**X-3. Participation gate (as built; §10 A-1/A-2 need contract wording).** A player who did
**not** participate (0 accepted answers) earns **0 XP**, no badges, no `daily_first`/
`daily_streak`, and no `dailyStreak`/`lastPlayedAt` update from that match, whatever the
outcome. Their stats (`matchesPlayed`, `wins/losses/draws`, `currentWinStreak`) are still
updated, so a leaver who never answered still records a loss. If **neither** player
participated the match is `abandoned` (O-4). CONTRACT v1.0 §3.5.6 ("the leaver … still
receives participation XP") is therefore true only when the leaver answered at least once.

**X-4. Rank position** = `1 + count(users ahead in the total order xp desc, wins desc,
createdAt asc)`. Because the order is total, positions are unique (1-2-3-4, never 1-2-2-4) and
equal to the row index of the full leaderboard. The same formula produces
`user.rank.position` on the profile (`leaderboardService.positionOf`) and `position` on
`GET /api/leaderboard/global` (`skip + i + 1`); the two must never diverge. (CONTRACT §1.4
says "strictly more XP" — competition ranking; the as-built total-order rank is adopted here
because it is self-consistent with the sort; §10 A-10.)

**X-5. Tier** is a pure function of lifetime XP (table in CONTRACT §1.4). `tierBefore`/
`tierAfter` in `MatchResult` are computed from `xpBefore`/`xpAfter`.

**X-6. Leaderboard ordering** (`global`): `xp desc, wins desc, createdAt asc`. The sort must
be total (the last key is unique) so pagination is stable.

---

## 6. Weekly rankings (FR-07)

**W-1. Attribution.** A match's XP belongs to the ISO week of `match.finishedAt` (server
time), never `startedAt`. A match finishing at Sunday 23:59:59.999 UTC belongs to the ending
week; one finishing at Monday 00:00:00.000 UTC belongs to the new week.

**W-2. Source of truth.** Weekly XP for a user = `Σ players[me].xpEarned` over counted
matches with `finishedAt` in the week (bonus rows included, as CONTRACT says). As built, this
sum is maintained incrementally in `WeeklyScore { userId, weekKey, xpEarned, matchesPlayed,
wins }` (unique on `(userId, weekKey)`), incremented **only inside the single finalisation**
(`resultService.js:104-108`), and `Match.weekKey` is stamped at the same time so the two can
be reconciled (`Σ Match.players[u].xpEarned where weekKey = W` must equal
`WeeklyScore(u, W).xpEarned`). Nothing is reset at rollover; a new week simply has no rows
yet. Invariant: no code path other than finalisation may write `WeeklyScore`.

**W-3. `weekKey` algorithm** (ISO-8601): take the UTC date, shift to the Thursday of its week
(`date + (4 - isoWeekday)`), `year = thatThursday.getUTCFullYear()`, `week = 1 + floor((thatThursday - Jan 4 of year's week-Thursday) / 7 days)`. Must be unit-tested across a
year boundary (e.g. 2026-12-31 → `2026-W53`, 2027-01-04 → `2027-W01`).

**W-4. Ordering** (`weekly`): `xpEarned desc, wins desc, updatedAt asc` — among ties, the
player who reached that total first ranks higher (as built, `leaderboardService.js:49,72-78`;
CONTRACT does not specify weekly tie-breaks, §10 A-4). `position` is the row index in this
order, computed identically for `entries` and `me`.

**W-5. `me` is `null`** when the user has no counted match in the week; it is never `{
position: 0 }`.

**W-6. Abandoned matches never appear** in weekly sums (`xpEarned` is 0 and status is not
`finished`).

---

## 7. Streaks & badges (FR-10)

### 7.1 Daily participation streak

Fields: `stats.dailyStreak`, `stats.lastPlayedAt`. Updated **once per counted match in which
the player participated** (X-3), inside finalisation, using `finishedAt`:

```
today = utcDay(finishedAt); last = lastPlayedAt ? utcDay(lastPlayedAt) : null
if last === today        → dailyStreak unchanged, no daily_first
elif last === today - 1d → dailyStreak += 1, daily_first awarded
else                     → dailyStreak = 1, daily_first awarded
lastPlayedAt = finishedAt
```

**S-1. Displayed streak** (`effectiveDailyStreak`): the stored value is "as of last match". For
display, if `utcDay(now) - utcDay(lastPlayedAt) > 1 day` the streak is **broken** and the
UI shows 0. Server should expose this (or the client derives it); do not show a stale 5
after a week away. (§10 A-5.)

**S-2. Timezone.** UTC only. A player in UTC-8 who plays at 17:00 local Monday and 17:00
local Tuesday is credited with two consecutive UTC days (Tue 01:00, Wed 01:00). Documented.

### 7.2 Win streak

```
outcome win  → currentWinStreak += 1; bestWinStreak = max(best, current)
outcome loss → currentWinStreak = 0
outcome draw → currentWinStreak = 0           // a draw breaks "in a row"
```

Forfeit wins count as wins; forfeit losses as losses. Abandoned matches do nothing.

### 7.3 Badges

**B-1. Awarded at most once per user per key**; stored as `{ key, earnedAt }` on the user
and added with `$addToSet`-equivalent semantics keyed on `key`. The catalog (keys, names,
rules) is CONTRACT §2.6.

**B-2. Evaluation order inside finalisation:** (1) outcome, (2) stats update, (3) streak
update, (4) XP rows, (5) badge evaluation against the **updated** stats. `newBadges` =
badges whose `earnedAt === finishedAt` of this match.

**B-3. Precise criteria** (evaluated after the update):

| key | criterion |
| --- | --- |
| `first_match` | `matchesPlayed ≥ 1` (counted match, any outcome, participation not required) |
| `first_win` | `wins ≥ 1` |
| `five_wins` | `wins ≥ 5` |
| `perfect_match` | this match's `perfect` XP row applied |
| `win_streak_3` | `currentWinStreak ≥ 3` |
| `daily_streak_3` / `daily_streak_7` | updated `dailyStreak ≥ 3` / `≥ 7` |
| `veteran_25` | `matchesPlayed ≥ 25` |
| `sharpshooter` | `correctAnswers ≥ 100` |

**B-4. Idempotent.** Re-running badge evaluation with the same stats yields the same set; a
badge never disappears even if the stat later drops (it cannot — stats are monotonic).

---

## 8. Concurrency invariants & race-condition catalogue

The engine is a single Node process with an in-memory `Map<matchId, LiveMatch>` plus
MongoDB as the durable record. The invariants below are what the code must guarantee; §8.2
is the audit checklist applied to the real code (results in §10).

### 8.1 Invariants

- **I-1 No `await` between check and mutate.** Every accept/reject decision (duplicate
  answer, wrong index, phase closed, already finalised) is made synchronously against
  in-memory state and the in-memory state is mutated **before** the first `await`
  (persistence). Otherwise two events in the same tick window both pass the check.
- **I-2 Single finalisation.** `finished`/`abandoned` is entered through one function guarded
  by (a) a synchronous in-memory flag (`live.finalising = true`) and (b) an atomic DB
  transition `findOneAndUpdate({ _id, status: 'active' }, { $set: { status: 'finished', ... } })`
  whose `null` result means "someone else finalised — return without applying XP".
- **I-3 Generation-guarded timers.** Each armed timer captures `(questionIndex, phase)` (or a
  monotonically increasing `generation` counter). On fire it returns immediately unless the
  captured values still equal the live state. All pending timers are cleared on finalisation.
- **I-4 One active match per user.** `queue:join`/`room:*` refuse with `ALREADY_IN_MATCH`
  while the user is a participant in a `status: active` match; the pairing step must atomically
  take two *distinct* users out of the queue.
- **I-5 User-keyed, not socket-keyed.** Answers, presence and room membership are keyed by
  `userId`. `connected` = user has ≥ 1 live socket. A second tab never doubles an answer.
- **I-6 Persist before ack, broadcast after persist.** `match:answer`: mutate memory → write
  DB → ack caller → `match:score` to room. If the write fails, revert the in-memory answer and
  ack `INTERNAL_ERROR` (otherwise memory and DB diverge and a reconnect shows a different
  state).
- **I-7 Immutable once finished.** No handler may mutate a `finished`/`abandoned` match or its
  players' XP a second time. "Play again" = new match (§9.4).
- **I-8 Idempotent reconnect.** `match:join` on any match the user participates in returns the
  current state (including `finished`/`abandoned`) and (re)joins the room; it never errors
  because the match is over.

### 8.2 Race-condition checklist (audit items)

| ID | Scenario | Required behaviour | Typical bug |
| --- | --- | --- | --- |
| RC-1 | Double-click submit, same socket, same tick | 1st accepted, 2nd `duplicate: true` with original result; one `match:score` | check-then-`await`-then-set (I-1) |
| RC-2 | Same user answers from two tabs simultaneously | as RC-1 (user-keyed) | answers keyed by `socket.id` |
| RC-3 | Answer arrives in the same tick as the question timer fires | whichever runs first wins deterministically; the loser is `QUESTION_CLOSED` or ignored; no answer recorded after `reveal` began | timer sets phase after an `await`, so the answer slips in |
| RC-4 | Both answered → early close; original question timer fires later | timer is cleared **and** generation-guarded; no double `reveal`, no skipped question | only `clearTimeout` (fails if the callback is already queued) or only guard |
| RC-5 | Final reveal timer and `match:leave` (or two `leave`s) race | exactly one finalisation; one XP application; one `match:finished` | finalisation without atomic status filter → XP applied twice |
| RC-6 | `match:leave` while the final question's "both answered" path is already finalising | second path sees `finalising`/`null` from `findOneAndUpdate` → return; leaver gets `MATCH_NOT_ACTIVE` | `endReason` flips to `forfeit` on an already-completed match |
| RC-7 | `queue:join` twice quickly / from two tabs | `ALREADY_QUEUED`; never paired with self; never two matches | queue is an array of sockets |
| RC-8 | Two users `room:join` the same code concurrently | first wins → `matchId`; second `ROOM_FULL`/`ROOM_NOT_FOUND` | room deleted after an `await` |
| RC-9 | Reconnect replays `match:answer` for an earlier index | `WRONG_QUESTION` (index ≠ current) — not re-scored | handler indexes `questions[payload.index]` without comparing to current |
| RC-10 | Server restart mid-match | boot marks `active` → `abandoned`; `match:join` returns that state; no XP | matches stay `active` forever; users stuck with `ALREADY_IN_MATCH` |
| RC-11 | Finalise: status flipped, process dies before XP applied | at minimum documented; recommended `xpApplied` flag + boot repair pass | silent XP loss |
| RC-12 | Timer fires for a match already finalised/abandoned | no-op (I-3) | `TypeError` on `live.questions[idx]` crashes the process |
| RC-13 | `match:answer` during `countdown` or `reveal` | `WRONG_QUESTION` if `questionIndex !== current`, else `QUESTION_CLOSED` | accepted and scored against the next question |
| RC-14 | Two `Date.now()` calls for one event | single `now` (T-8) | `timeMs` and `startedAt` from different instants |
| RC-15 | Last question answered by both → `reveal` → finalise, while a late `match:answer` for the last index arrives | `QUESTION_CLOSED` | finalisation reads scores after the late write |
| RC-16 | Disconnect during `queue` | queue entry removed on last-socket disconnect; no pairing with an absent player | ghost matches that time out 0–0 |

---

## 9. Disconnect, reconnect, abandon, restart

### 9.1 Disconnect (socket drop, tab close, network loss)

- A disconnect is **not** a forfeit and **not** a leave. The match continues (T-7).
- When the user's *last* socket disconnects: `players[me].connected = false`, emit
  `match:presence { connected: false }` to the room. Their open question(s) time out with 0.
- Queue and room: if the user is still offline 3 s later (`OFFLINE_GRACE_MS`,
  `socket.js:8`), their queue entry is removed and any room they host is cancelled
  (`matchmaking.dropUser`). The 3 s grace keeps a page refresh from losing a queue slot
  (RC-16, §10 A-6). A `room:join` against a host who is already in a match is refused
  (`ROOM_NOT_FOUND`) and the room is cancelled (`matchmaking.js:144-147`).

### 9.2 Reconnect

- New socket authenticates → `session:ready { activeMatchId }`. If set, the server has already
  joined the socket to the room and sends `match:state` (full snapshot incl. `myAnswer` for the
  current question). The client renders from that snapshot and recomputes `offset` (T-2).
- `match:join { matchId }` is the explicit path (page reload). It is idempotent (I-8).
- Presence flips back: `connected: true` + `match:presence`.
- Nothing is re-played: answers already accepted are visible via `myAnswer`/`reveal`; the
  client must not resubmit (if it does, RC-1/RC-9 make it harmless).
- NFR-04 is satisfied because each accepted answer is persisted before its ack (I-6); a
  reconnecting player never loses recorded answers.

### 9.3 Leave / forfeit

`match:leave` is the **only** voluntary exit. Rules in O-3. The UI must confirm before
sending it ("Leaving forfeits the duel"). Navigating away/refreshing is a disconnect (§9.1),
not a leave.

### 9.4 Restart / play again

- A finished or abandoned match is immutable (I-7). "Play again" creates a **new** match with
  a **new** question sample via the normal paths (`queue:join` or `room:create` + share the
  code). There is no in-place restart and no `match:restart` event.
- Reloading the page mid-match is a reconnect (§9.2), not a restart. The question timer does
  not reset.

### 9.5 Server process restart

- Live timers are in memory and are lost. On boot: `updateMany({ status: 'active' }, { $set: {
  status: 'abandoned', endReason: 'abandoned', finishedAt: now } })` (CONTRACT §3.5.7). No XP,
  no stats (O-4). Players reconnecting get `activeMatchId: null`; a client still on the match
  page calls `match:join` and receives the `abandoned` state and shows "This duel was
  interrupted and has been voided."
- Queue and rooms are in-memory and empty after restart; `session:ready.queue/room` are
  `null`, so the client should return the user to the lobby.
- Future (not v1): resume matches whose `phaseEndsAt` is still in the future.

---

## 10. Proposed amendments to `docs/CONTRACT.md` (mostly implemented — wording for the contract owner; A-5 still a decision)

| # | Contract text (v1.0) | Proposal | Why |
| --- | --- | --- | --- |
| A-1 | A match that runs to the end with no answers from anyone is `completed`, draw, both get `draw 30 + daily_first 20 + daily_streak` | Finalise as `abandoned` (void) when **neither** player has an accepted answer | Two devices / two disconnects → free 50+ XP each per cycle; leaderboard integrity (FR-06). **Implemented** (`resultService.settle` gate, verified live); contract §3.5 needs the wording |
| A-2 | §3.5.6 "the leaver … still receives participation XP" | Participation gate (X-3): 0 accepted answers ⇒ 0 XP, no daily credit; stats still record the loss | Queue → leave in countdown farmed 15 XP + daily bonus with zero play and handed the opponent 50. **Implemented** (verified live); contract §3.5.6 needs "if they answered at least one question" |
| A-3 | `daily_streak` row: "5 × min(dailyStreak, 6) when dailyStreak ≥ 2" (per match?) | Award only together with `daily_first` (first counted match of the UTC day) | Otherwise every match of the day pays up to +30. **Already implemented this way** (`scoring.js:71`); contract wording only |
| A-4 | Weekly ordering unspecified | Adopt as built: `xpEarned desc, wins desc, updatedAt asc` | Deterministic; document in contract §2.4 |
| A-5 | `stats.dailyStreak` shown as stored | Expose/derive `effectiveDailyStreak = 0` when `utcDay(now) − utcDay(lastPlayedAt) > 1` | A stale "5-day streak" a month later is wrong. Not implemented (`User.toPublic` returns the stored value) |
| A-6 | Rooms "expire after 10 minutes if nobody joins" | Remove queue entries and cancel rooms when the user's last socket has been gone for 3 s | **Implemented** (`socket.js:8,126-137`, `matchmaking.dropUser`); contract should state it |
| A-7 | Win streak and draws unspecified | Draw resets `currentWinStreak` to 0 (§7.2) | **Implemented** (`resultService.js:64`); contract wording only |
| A-8 | RC-11 XP loss window | Make `finalize` resumable and idempotent per `(user, match)`; bound the `finalizing` wait | **Implemented**: claim → compute-once persisted on the Match → per-user `$inc` guarded by `settledMatchIds` → commit; `recoverStale` resumes `finalizing` matches at boot and every 60 s; concurrent callers wait ≤ 5 s then return `null`. Contract §3.5.5/§3.5.7 should mention the sweep |
| A-9 | §3.2/§3.3 `match:leave` on a finished match | Document the as-built idempotent ack `{ left: true, alreadyFinished: true }` | Friendlier for double-clicks; client already tolerates both |
| A-10 | §1.4 "position = 1 + number of users with strictly more XP" | Document the as-built total-order position (xp desc, wins desc, createdAt asc) | Matches `leaderboardService.positionOf` and the list index; no duplicate positions |

---

## 11. Worked examples

**E-1 Normal match, 7 questions.** Ada: 5 correct (scores 142,130,100,150,120) = 642; Linus:
5 correct = 642 → **draw**. Both: `draw 30 + correct 50 = 80`; if first match today for Ada
with yesterday's play → `+ daily_first 20 + daily_streak (streak 3 → 15)` = 115. Win streaks
both reset to 0.

**E-2 Forfeit in question 3.** Ada 250 (2 correct), Linus 300 (2 correct). Linus sends
`match:leave`. Result: `winnerId: ada`, `endReason: forfeit`. Ada: `win 50 + correct 20` (+
daily rows if applicable). Linus: under CONTRACT v1.0 `loss 15 + correct 20`; under A-2 the
same (he participated). Neither is `perfect` (questionCount is 7).

**E-3 Leave during countdown.** Linus leaves at `questionIndex -1`. Nobody has answered, so
the match is `abandoned` (O-4 b): no XP, no stats for either player (verified live). Had Ada
already answered Q1 when Linus left, it would be a `forfeit`: Ada `win 50 + correct`, Linus
`loss` in stats but **0 XP** (did not participate).

**E-4 Both tabs closed, match runs out 0–0.** `abandoned`, nothing earned (verified live).
Under the literal CONTRACT v1.0 wording this would have been a `completed` draw paying ≥ 30 XP
each — the contract text should be updated (A-1).

**E-5 Week boundary.** Match starts Sun 2026-10-11 23:58:30 UTC, finishes Mon 2026-10-12
00:00:40 UTC → counted in `2026-W42` (the new week), per W-1.

**E-6 Streak across UTC midnight.** Last played Mon 23:50 UTC, next match finishes Tue 00:05
UTC → consecutive day, `dailyStreak + 1`, `daily_first` awarded even though only 15 minutes
passed.

---

## 12. As-built verification (server/src as of 2026-10-06 12:53 PDT)

Each rule above was checked against the code; where behaviour was reproduced in a live run
(scratch copy of `server/src` + in-memory MongoDB, two Socket.IO clients) it is marked
**reproduced**. Open defects carry a `G-n` id and are detailed with fixes in §10.

| Rule / check | Where | Status |
| --- | --- | --- |
| T-1 server-owned phase clock, single timer per match | `engine.js:179-229` (`schedule`, `startCountdown`, `startQuestion`, `closeQuestion`) | OK |
| T-2 client display-only countdown, no "time's up" emit | `client/src/hooks/useCountdown.ts`, `useMatch.ts` (no emit on expire) | OK |
| T-3/T-4 in-time check & single `receivedAt` | `engine.js:288-297` | OK (+150 ms defensive bound) |
| T-5 early close when both answered, timer cleared + guarded | `engine.js:324-338`, `closeQuestion` guard `:218` | OK |
| T-6 per-question `timeLimitMs` snapshot, defaults | `engine.js:117-125` | OK |
| T-7 timers run with nobody connected | `engine.js` timers independent of sockets | OK |
| T-8 one `now` per transition | phase transitions OK; `engine.finish` samples `now()` for `phaseStartedAt` while `finalize` stamps `finishedAt` from its own `Date.now()` | G-8 (low, cosmetic) |
| Q-1 snapshot at creation, fresh `$sample` of active questions | `engine.js:114-136`, `questionService.sample` | OK (AC-01/AC-06) |
| Q-2 one answer per `(match,user,index)`, duplicate ack with original result | `engine.js:283-287,303` | OK (reproduced) |
| Q-3 points formula | `scoring.js:20-24` | OK |
| Q-4 `correctIndex` only in reveal / finished review | `engine.js:64-84`, `routes/matches.js:21-23` | OK |
| O-1/O-2 tie = draw, no tiebreak | `scoring.js:42-44` | OK |
| O-3 forfeit: leaver loses regardless of score | `scoring.js:34-41`, `engine.js:343-351` | OK; idempotent ack (A-9) |
| O-4 abandoned on boot, no XP | `resultService.js:155-161`, `server.js:43` | OK (RC-10) |
| X-1 XP monotonic | `User.xp min:0`, only `$inc` with non-negative totals | OK |
| X-2 XP rows incl. `daily_streak` only with `daily_first` | `scoring.js:54-77`, `resultService.js:52-58` | OK |
| X-3 participation gate | `resultService.settle` (zero-answer → `abandoned`; non-participant → 0 XP/badges/daily, stats still recorded) | OK — G-4 fixed, verified live |
| X-4 rank position consistent profile vs leaderboard | `leaderboardService.js:9-19,40` | OK (total order) |
| X-5 tiers from `xpBefore`/`xpAfter`, `xpBefore` fresh at finalisation | `resultService.settle` step 2 (`xpBefore = user.xp`), `engine.createMatch` refetches users | OK — G-2 fixed, verified live (`xpAfter − xpBefore === xpEarned` on consecutive matches) |
| X-6 global ordering total, indexed | `leaderboardService.js:34`, `User.js:46` | OK |
| W-1/W-3 ISO week by `finishedAt`, year boundaries | `resultService.js:35-36`, `utils/time.js` (checked 10 dates) | OK |
| W-2 WeeklyScore only written in finalisation, idempotent per match | `resultService.settle` step 3 (`settledMatchIds` guard, duplicate-key tolerant upsert) | OK |
| W-5 `me: null` with no weekly row | `leaderboardService.js:68-90` | OK |
| S daily streak transitions | `resultService.js:52-58` | OK |
| S-1 stale streak display | `User.js:76` returns stored value | A-5 open |
| 7.2 win streak (draw resets) | `resultService.js:64` | OK |
| B-1..B-4 badges once, after stats update, `newBadges` at `finishedAt` | `badgeService.js`, `resultService.settle` step 2/3 | OK |
| I-1 no await between check and mutate (answers) | `engine.js:283-305` | OK |
| I-1 no await between check and reserve (match creation) | `engine.createMatch` synchronous `pending` set + `matchmaking.withUserLock` + `isBusy` checks | OK — G-1 fixed, verified live (second join → `ALREADY_IN_MATCH`, one match) |
| I-2 single finalisation, resumable | `engine.finish` flag + `resultService.finalize` claim; waiters bounded to 5 s; `recoverStale` resumes at boot + every 60 s | OK — G-3 fixed, verified live (returns after 5.06 s) |
| I-3 generation-guarded timers | `engine.js:204,218` | OK |
| I-5 user-keyed answers/presence, last-socket semantics | `engine.js:89`, `presence.js`, `socket.js:126-137` | OK |
| I-6 persist before ack, rollback on failure, `matchedCount` checked, in-flight writes drained before finalisation | `engine.submitAnswer` (`pendingWrites`, `matchedCount`), `engine.finish` | OK — G-6 fixed |
| I-7 finished immutable | `submitAnswer`/`forfeit` status checks | OK |
| I-8 idempotent `match:join` incl. finished/abandoned/finalizing | `engine.attach`, `stateFromDoc` (`finalizing`/unknown-active → `finished` with `result: null`) | OK — phantom countdown fixed |
| RC-7 queue self-pair / double join | `matchmaking.js:79-92` | OK |
| RC-8 concurrent `room:join` | `matchmaking.js:151-153` (sync delete before await) | OK |
| RC-9 replay of old index | `engine.js:280-282` | OK |
| RC-13 answer in countdown/reveal | `engine.js:280-291` | OK |
| RC-16 disconnect while queued | `socket.js:131-136` | OK (3 s grace) |
| Payload coercion `optionIndex: null` → 0 | `socket.js` passes raw values; engine `Number.isInteger` rejects | OK — G-5 fixed, verified live (`VALIDATION_ERROR`) |
| Matchmaking failure leaves partner un-queued silently | `matchmaking.joinQueueLocked` re-inserts the partner and re-emits `queue:status queued` | OK — G-7 fixed |
| Re-`queue:join` while already queued | `matchmaking.joinQueueLocked` → `ALREADY_QUEUED` (was: silent preference update) | OK, contract-conformant; client must `queue:leave` to change category |
