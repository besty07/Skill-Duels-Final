# SkillDuels — Realtime Protocol: Lifecycle, Invariants and Audit

Scope: realtime protocol audit. This document explains how the Socket.IO protocol in
`docs/CONTRACT.md` §3 behaves end-to-end **as built** in `server/src/game/*`, draws the event
lifecycles, lists the invariants the server must hold, and records the audit findings with
`file:line` references, severity, reproduction and a proposed fix. It changes no application
code; defects are listed for the server maintainers in §4–§5.

Audit method: static review of `server/src/game/{socket,engine,matchmaking,presence,
resultService,scoring}.js`, `server/src/server.js`, `server/src/index.js`, then an empirical
harness that boots the real server (`createServer` + `mongodb-memory-server`) and drives
`socket.io-client` through 27 scenarios (test pacing: countdown 150 ms, reveal 150 ms,
question cap 1500 ms, 3 questions).

> **Re-verification (12:52 PDT).** The server maintainers applied fixes for RT-1…RT-9 at 12:49.
> Both harness batches were re-run against that code: **27/27 scenarios pass** — all six
> reproduced defects and the three design notes are resolved. §5 keeps the original evidence
> for traceability and adds a *Status* line per finding. `file:line` references in §5 are from
> the 12:43 snapshot; the fix locations are listed in §5a. `resultService.js` was still being
> rewritten (resumable `settle()`/`resume()` finalisation) at the time of the re-run and should
> be re-verified once stable.

Spec traceability: FR-03 two-player matches · FR-04 per-question countdown · FR-05 live
scores · NFR-01 no noticeable delay · NFR-03 socket authentication · NFR-04 nothing lost on
disconnect · AC-01 same question set · AC-02 opponent sees score without manual action ·
AC-03 countdown zero closes question and advances · AC-04 XP/rank updated once on finish.

---

## 1. Protocol summary (as built)

| Direction | Event | Purpose | Code |
| --- | --- | --- | --- |
| C→S handshake | `auth.token` or `Authorization` header (`?token=` fallback removed 12:49, RT-7) | JWT verified in `io.use`, user re-loaded from DB | `socket.js:22-36` |
| S→C | `session:ready` | `{ userId, username, serverTime, activeMatchId, queue, room }` | `socket.js:78-85` |
| C→S | `queue:join` / `queue:leave` | Public matchmaking, keyed by **userId** | `matchmaking.js:72-112` |
| C→S | `room:create` / `room:join` / `room:cancel` | Private rooms, 6-char code from a 32-symbol alphabet, 10-min TTL | `matchmaking.js:115-175` |
| C→S | `match:join` | (Re)attach; returns personalised `MatchState` | `engine.js:367-380` |
| C→S | `match:answer` | One accepted answer per `(match, user, question)` | `engine.js:272-342` |
| C→S | `match:leave` | Forfeit | `engine.js:344-352` |
| C→S | `ping:time` | Clock offset | `socket.js:125` |
| S→C | `queue:status` / `room:status` | Matchmaking progress | `matchmaking.js` |
| S→C | `match:state` | Full snapshot on every phase change and (re)join | `engine.js:48-95` |
| S→C | `match:score` | After every accepted answer, to both players | `engine.js:326-337` |
| S→C | `match:presence` | Opponent connected/disconnected (last socket only) | `engine.js:354-364` |
| S→C | `match:finished` | Final `MatchResult`, once | `engine.js:261` |
| S→C | `error` | Out-of-band failure (e.g. match creation failed) | `socket.js:59`, `matchmaking.js:65-66` |

Delivery model: every player-facing emit targets the Socket.IO room `user:<userId>`
(`engine.js:91-99`, `matchmaking.js:31`), which every socket of that user joins at connect
(`socket.js:66`). So all tabs of a user receive everything, and nobody else can. The
`match:<id>` room is also joined (`engine.js:168-172, 371`) but nothing is ever emitted to it.

Timing constants: `DEADLINE_GRACE_MS = 150` (`engine.js:17`) — answers arriving up to 150 ms
after `phaseEndsAt` are accepted if the server timer has not fired yet; `RETENTION_MS = 60 s`
(`engine.js:19`) — finished matches stay in memory for late `match:join`; `OFFLINE_GRACE_MS =
3000` (`socket.js:8`) — a fully disconnected user is removed from queue/room after 3 s.

---

## 2. Match phase state machine (server authoritative)

```
                 createMatch()               timer(MATCH_COUNTDOWN_MS)
  [Match doc] ─────────────────▶ countdown ─────────────────────────▶ question[0]
   status=active                (qIndex=-1)                             │
                                                                        │ timer(timeLimitMs)
                                                                        │   OR both answered (early close)
                                                                        ▼
               ┌──────────────────────────────────────────────────── reveal[i]
               │ timer(MATCH_REVEAL_MS)                                │
               │   i+1 < questionCount                                 │ i+1 == questionCount
               ▼                                                       ▼
          question[i+1]                                 finish() ──▶ finalize(): active ─CAS─▶ finalizing ─▶ finished
                                                                          (XP/stats/badges/weekly applied once)

  Any phase ── match:leave (participant) ──▶ finish(forfeit) ──▶ finished (endReason=forfeit)
  finalize() with zero answers from both players ──▶ abandoned (participation gate, resultService.js:39-50; no XP)
  Any phase ── process exit ─────────────▶ next boot: abandonStale() ──▶ abandoned (no XP)
  Disconnect of one or both players  ──▶ NO transition; timers keep running (§3.5.6)
```

Implementation map: `startCountdown` `engine.js:193-201`, `startQuestion` `203-215`,
`closeQuestion` `217-229`, `finish` `231-269`, `schedule` `179-191` (one handle per match,
cleared before re-arming), CAS claim `resultService.js:16-20`, boot sweep
`resultService.js:168-174` called from `server.js:48` **before** `listen()`.

Invariants and verdicts:

| # | Invariant | Verdict |
| --- | --- | --- |
| I-1 | One live timer per match; every transition clears the previous handle | ✅ `schedule()` clears; `finish()` clears |
| I-2 | `question → reveal` from two sources (timer, second answer) is idempotent | ✅ guard at `engine.js:218`; verified T2 |
| I-3 | `finalize()` runs once per match; XP applied once | ✅ in-memory `live.finishing` + DB CAS; verified by concurrent double forfeit |
| I-4 | `phaseEndsAt` and the timer share one `Date.now()` sample | ✅ `engine.js:206-214`; reveal observed 1 ms after `phaseEndsAt` |
| I-5 | `match:state` differs between players only in `myAnswer` | ✅ `stateFor()` |
| I-6 | No answer in flight when `finalize()` reads the Match document | ✅ since 12:49 — `pendingWrites` drained in `finish()` (was ❌ RT-2) |

---

## 3. Event lifecycle diagrams (as built)

### 3.1 Connection, authentication and session recovery

```mermaid
sequenceDiagram
    participant C as Client (tab)
    participant IO as io.use() auth
    participant S as connection handler
    participant E as engine (in-memory)
    participant DB as MongoDB

    C->>IO: connect { auth: { token } }
    IO->>DB: authService.authenticateToken → verify JWT, User.findById
    alt token missing / invalid / expired / user deleted
        IO-->>C: connect_error (message "UNAUTHORIZED")
    else valid
        IO->>IO: socket.data.user = User doc (captured once — see RT-3), socket.data.userId = sub
        IO->>S: connection
        S->>S: socket.join("user:<userId>"); presence.add(userId, socket.id); clear offline grace timer
        S->>E: activeMatchFor(userId)
        S-->>C: session:ready { userId, username, serverTime, activeMatchId, queue, room }
        alt activeMatchId
            S->>E: attach(socket, matchId) → join match room, setConnected(true)
            E-->>Opp: match:presence { userId, connected:true }
            S-->>C: match:state (full snapshot incl. myAnswer)
        end
    end
```

### 3.2 Public matchmaking (`queue:join`)

```mermaid
sequenceDiagram
    participant A as Player A
    participant S as matchmaking
    participant E as engine
    participant B as Player B
    participant DB as MongoDB

    A->>S: queue:join { categoryId } (ack)
    S->>S: assertFree(A)            ── sync, before any await
    S->>DB: resolveCategory / ensurePlayable   ── awaits (now inside a per-user lock, RT-1 fixed)
    S->>S: cancelRoom(A); queue.has(A)? → ALREADY_QUEUED
    S->>S: no compatible partner → queue.set(A)
    S-->>A: ack { ok, status:"queued" } + queue:status { status:"queued", queuedAt }

    B->>S: queue:join { categoryId: null }
    S->>S: partner = first waiting entry with userId ≠ B, not busy, online, compatible category (A)
    S->>S: queue.delete(A)          ── sync, before await (prevents a third joiner taking A)
    S->>E: createMatch([A,B])
    E->>E: userMatch/pending has A|B? → ALREADY_IN_MATCH; pending.add(A,B) synchronously (RT-1 fixed)
    E->>DB: User.find fresh xp (RT-3 fixed) · Category.findOne · Question.aggregate($sample N) · Match.create (snapshot)
    E->>E: matches.set, userMatch.set(A,B), join sockets to match room
    E-->>A: match:state { phase:"countdown", questionIndex:-1, phaseEndsAt }
    E-->>B: match:state (identical)
    S-->>A: queue:status { status:"matched", matchId, matchedAt }
    S-->>B: ack { ok, status:"matched", matchId } + queue:status matched
    Note over S,E: on createMatch failure: ack error to B, A is re-queued + queue:status queued (RT-4 fixed)
```

### 3.3 Private room (`room:create` / `room:join`)

```mermaid
sequenceDiagram
    participant H as Host
    participant S as matchmaking
    participant G as Guest

    H->>S: room:create { categoryId } (ack)
    S->>S: assertFree; resolveCategory; leaveQueue(silent); cancel previous room
    S->>S: code = 6 × [A-Z2-9 minus I,O,0,1] via crypto.randomBytes, collision-checked
    S-->>H: ack { code, categoryId } + room:status { status:"waiting" }
    Note over S: TTL timer (ROOM_TTL_MS) → cancelRoom(host,"expired")

    G->>S: room:join { code } (ack)
    S->>S: ROOM_NOT_FOUND · ROOM_OWN (host == guest) · host already in a match → cancel + ROOM_NOT_FOUND
    S->>S: clearTimeout; rooms.delete(code)   ── sync, so a second guest gets ROOM_NOT_FOUND
    S->>S: createMatch([host, guest], mode:"room")
    S-->>H: room:status { status:"started", matchId } + match:state (countdown)
    S-->>G: ack { matchId, code } + room:status started + match:state
```

### 3.4 Question / answer / reveal loop

```mermaid
sequenceDiagram
    participant A as Player A
    participant E as engine
    participant B as Player B
    participant DB as MongoDB

    Note over E: startQuestion(i): t=now; phaseEndsAt=t+timeLimitMs; arm timer(timeLimitMs)
    E-->>A: match:state { phase:"question", question:{index,text,options,startedAt,endsAt}, myAnswer:null }
    E-->>B: match:state (identical; no correctIndex / explanation)

    A->>E: match:answer { matchId, questionIndex:i, optionIndex } (ack)
    E->>E: MATCH_NOT_FOUND · NOT_PARTICIPANT · MATCH_NOT_ACTIVE · integers? · WRONG_QUESTION (countdown or index≠i)
    E->>E: already answered? → ack { ok, accepted:false, duplicate:true, correct, points, timeMs, score } (no broadcast)
    E->>E: phase≠question or now > endsAt+150ms → QUESTION_CLOSED · optionIndex range → VALIDATION_ERROR
    E->>E: timeMs=now-startedAt; correct=opt==snapshot.correctIndex; points=correct?100+round(50·remaining/limit):0
    E->>E: reserve in memory (answers.set, score+=points) ── sync
    E->>DB: Match.updateOne({_id,status:"active", no answer for (user,i)}, {$push answer, $inc player score}) ── tracked in pendingWrites, matchedCount checked (RT-2 fixed)
    E-->>A: ack { ok, accepted:true, correct, points, timeMs, score }
    E-->>A: match:score { questionIndex:i, players:[{score,correctCount,answeredCurrent}], allAnswered }
    E-->>B: match:score (same payload; reveals that A answered, not which option)

    B->>E: match:answer (…)
    E->>DB: persist
    E-->>A: match:score { allAnswered:true }
    E-->>B: ack + match:score
    E->>E: allAnswered → closeQuestion(i): clear timer, phase=reveal, arm timer(MATCH_REVEAL_MS)
    E-->>A: match:state { phase:"reveal", reveal:{correctIndex, explanation, answers}, phaseEndsAt }
    E-->>B: match:state (identical, own myAnswer)
    Note over E: reveal timer → startQuestion(i+1) or finish({endReason:"completed"})
```

### 3.5 Timer-driven close with a silent player (AC-03) — observed

```
t0          question[0] opens, phaseEndsAt = t0 + 1500 (test cap)
t0+2ms      A answers → persisted → ack → match:score to A,B (allAnswered:false)
t0+1500ms   server timer fires; B never answered
            phase=reveal; match:state(reveal) reached B's client 1 ms after phaseEndsAt
t0+1501ms   B's late match:answer → ack { ok:false, error:{ code:"QUESTION_CLOSED" } }
t0+1650ms   reveal timer → question[1]
```

### 3.6 Disconnect, reconnect, refresh and multiple tabs (NFR-04) — observed

```mermaid
sequenceDiagram
    participant A1 as A tab 1
    participant A2 as A tab 2
    participant S as socket layer
    participant E as engine
    participant B as Player B

    A2-xS: disconnect (tab closed)
    S->>S: presence.remove → remaining=1 → return (no presence event)
    Note over B: B sees nothing (correct, multi-tab safe)

    A1-xS: disconnect (last socket)
    S->>E: setConnected(A,false) immediately
    E-->>B: match:presence { userId:A, connected:false }
    S->>S: offline grace timer 3 s → matchmaking.dropUser(A) (queue/room only; match untouched)
    Note over E: match timers keep running; A's open question times out with 0 points

    A1->>S: connect { auth:{ token } }
    S-->>A1: session:ready { activeMatchId }
    S->>E: attach → setConnected(A,true)
    E-->>B: match:presence { userId:A, connected:true }
    S-->>A1: match:state { phase, questionIndex, phaseEndsAt, scores, myAnswer (if answered) }
```

### 3.7 Forfeit and finalisation (AC-04) — observed with a concurrent double `match:leave`

```mermaid
sequenceDiagram
    participant A as Player A
    participant E as engine
    participant R as resultService
    participant B as Player B
    participant DB as MongoDB

    A->>E: match:leave (ack)
    B->>E: match:leave (ack, same tick)
    E->>E: finish(forfeit, A): live.finishing unset → clear timer, status/phase=finished, create finishing promise
    E->>E: finish(forfeit, B): live.finishing set → returns same promise (no-op)
    E->>R: finalize({ matchId, endReason:"forfeit", forfeiterId:A })
    R->>DB: findOneAndUpdate({ _id, status:"active" } → { status:"finalizing" })
    R->>DB: per player: User.findById → User.updateOne($set stats, $inc xp, $push badges) → WeeklyScore.updateOne (not transactional: RT-9)
    R->>DB: match.save() { status:"finished", winnerId:B, endReason, finishedAt, weekKey }
    E->>E: userMatch.delete(A,B)
    E-->>A: match:finished { result } then match:state { phase:"finished" }
    E-->>B: match:finished { result } then match:state
    E-->>A: ack { ok, left:true }
    E-->>B: ack { ok, left:true, alreadyFinished:true }
    Note over E: one match:finished per player; XP deltas in DB equal result.xpEarned (verified)
```

### 3.8 Shutdown and restart — observed

```
server.close()  (index.js SIGINT/SIGTERM → server.js close())
  ├─ socketLayer.shutdown()  clear offline-grace timers
  ├─ matchmaking.shutdown()  clear room TTL timers, drop queue/rooms
  ├─ await engine.shutdown() clear match timers; Match.updateMany(live ids, active → abandoned);
  │                          emit match:finished {endReason:"abandoned"} + terminal match:state to players (RT-8 fixed)
  ├─ io.disconnectSockets(true) → clients see "transport close" after the abandoned notice (verified 12:52)
  ├─ io.close() → httpServer.close() → mongoose.disconnect()

createServer() on next boot (server.js:27-50)
  ├─ connectDb
  ├─ resultService.abandonStale(): Match.updateMany({status in [active, finalizing]} → abandoned, endReason abandoned, finishedAt now)
  ├─ ensureAdmin
  └─ listen()   ← sweep completes before any socket can connect (verified: session:ready.activeMatchId = null,
                   match:join old id → status "abandoned", result.endReason "abandoned", XP unchanged)
```

---

## 4. Invariant checklist with verdicts

Verdict legend: ✅ verified by harness · ✅ᶜ verified by code reading only · ⚠️ design note · ❌ defect (see §5).

| # | Invariant | Spec | Verdict |
| --- | --- | --- | --- |
| A1 | JWT verified in `io.use`; identity only from token | NFR-03 | ✅ᶜ `socket.js:22-36` |
| A2 | Unknown/deleted users rejected at handshake | NFR-03 | ✅ᶜ `authenticateToken` loads the user |
| A3 | Token only via `auth.token` (not URL) | NFR-03 | ✅ since 12:49 (`?token=` now refused; was ⚠️ RT-7) |
| Q1 | Queue keyed by userId; second tab cannot double-enqueue | FR-03 | ✅ sequential and same-tick (`ALREADY_QUEUED`); was ❌ RT-1 |
| Q2 | Pairing excludes same userId (no self-match) | FR-03 | ✅ᶜ `matchmaking.js:86` |
| Q3 | Partner removed from queue before the first await | FR-03 | ✅ᶜ `matchmaking.js:98` |
| Q4 | `queue:leave` and last-socket disconnect both dequeue | FR-03 | ✅ᶜ (`dropUser` after 3 s grace) |
| Q5 | Category validated; creation failure reported to both | AC-06 | ✅ since 12:49 — partner re-queued (was ❌ RT-4) |
| Q6 | Offline users are not paired | FR-03 | ✅ since 12:49 — presence filter in partner loop (was ⚠️ RT-6) |
| R1 | Room: unguessable code, owner cannot join, capacity 2, TTL cleared on start | FR-03 | ✅ ROOM_OWN; second guest → ROOM_NOT_FOUND |
| ISO1 | Emits scoped to participants only | NFR-03 | ✅ stranger received no match events |
| ISO2 | Inbound match events validate participant | NFR-03 | ✅ NOT_PARTICIPANT on `match:join` and `match:answer` |
| SNAP1 | Questions sampled once and snapshotted onto Match | AC-01 | ✅ᶜ `engine.js:114-136` |
| SNAP2 | Identical `question` payload for both players | AC-01 | ✅ᶜ `stateFor()` from `live.questions` |
| SNAP3 | No `correctIndex`/`explanation` before reveal | NFR-03 | ✅ question keys = index,text,options,difficulty,timeLimitMs,startedAt,endsAt |
| ANS1 | Reject when status ≠ active | FR-05 | ✅ᶜ `engine.js:277` |
| ANS2 | Reject wrong index / countdown | AC-03 | ✅ WRONG_QUESTION |
| ANS3 | Reject after deadline by server clock | AC-03 | ✅ QUESTION_CLOSED during reveal |
| ANS4 | Duplicate ⇒ idempotent, first answer stands | FR-05 | ✅ `accepted:false, duplicate:true` |
| ANS5 | `optionIndex` integer in range | NFR-03 | ✅ out-of-range and `null` rejected (was ❌ RT-5) |
| ANS6 | Score server-side, persisted before ack | FR-05, NFR-04 | ✅ 3/3 answers persisted under a 400 ms slow write (was ❌ RT-2) |
| ANS7 | `match:score` to both immediately | AC-02 | ✅ |
| T1 | Server timer closes question regardless of clients | AC-03 | ✅ reveal 1 ms after `phaseEndsAt` |
| T2 | Both answered ⇒ early close, no double advance | AC-03 | ✅ reveal 1485 ms before nominal deadline |
| T3 | Timers cleared on finish/forfeit/shutdown | — | ✅ᶜ `engine.js:233, 415` |
| REC1 | Reconnect re-joins and gets full state incl. `myAnswer` | NFR-04 | ✅ |
| REC2 | Presence derived from socket-set size | NFR-04 | ✅ closing one of two tabs → no presence event |
| REC3 | Match continues while players offline | §3.5.6 | ✅ᶜ |
| FIN1 | Finalisation once; XP once | AC-04 | ✅ concurrent double forfeit → 1 `match:finished`, XP delta = `xpEarned` |
| FIN2 | Result values self-consistent | AC-04 | ✅ `xpBefore === previous xpAfter`, `xpAfter − xpBefore === xpEarned` (was ❌ RT-3) |
| SD1 | Graceful shutdown closes io/http/mongoose, clears timers | NFR-04 | ✅ players get abandoned notice, DB `abandoned` before sockets close (was ⚠️ RT-8) |
| SD2 | Boot marks stale matches abandoned before accepting sockets | §3.5.7 | ✅ |
| SC1 | Single-process in-memory engine documented | NFR-02 | ✅ᶜ `engine.js:21-23`; see `docs/OPERATIONS.md` |

---

## 5. Findings (bug report)

Severity: **High** = wrong game state visible to players / data integrity; **Medium** =
wrong result or stuck UI under realistic timing; **Low** = hardening; **Info** = document.
Harness evidence (repro scripts) was kept outside the repository and
`repro*_results.json` (outside the repo).

### RT-1 (High) — Concurrent `queue:join` from one user is not serialised: stale queue entry or two simultaneous matches

**Status (12:52 re-run): FIXED.** Same-tick double `queue:join` → acks `["matched","ALREADY_QUEUED"]`, no stale queue entry, third joiner `queued`; two-waiter variant creates exactly 1 match. Fix: `withUserLock` (`matchmaking.js:34-43`), `engine.isBusy` + synchronous `pending.add` before the first `await` (`engine.js:103-119`), partner loop skips busy/offline users (`matchmaking.js:98-106`).

**Where.** `server/src/game/matchmaking.js:73-99` (guards `assertFree` :73 and `queue.has`
:79 are evaluated once; two `await`s at :75-76 sit between them and the pairing at :85-99;
nothing is re-checked after `startMatch` resolves). `server/src/game/engine.js:104-108`
(`userMatch.has` checked before three `await`s; `userMatch.set` only at :167).

**Reproduced.**
- One waiting partner P; user U emits `queue:join` twice in the same tick (double-click or two
  tabs). Acks: `["matched","queued"]`. Afterwards `engine.activeMatchFor(U)` is set **and**
  `matchmaking.infoFor(U).queue` is set. The next joiner R gets
  `ok:false, error.code:"ALREADY_IN_MATCH"` (with U's matchId) and is **not queued**; U's stale
  entry is deleted; R must retry.
- Two waiting partners in different categories (P in cat1, Q in cat2) and U joins with
  `categoryId:null` twice in the same tick. Acks: `["matched","matched"]`, **2 Match documents
  created**, `Match.find({playerIds:U, status:active})` = 2, `userMatch(U)` points at the
  second. U's client receives two interleaved `match:state` streams; P plays against a player
  who can never answer in P's match; both matches award XP.

**Fix (server).** Add a per-user in-flight lock and re-check guards after every `await`:

```js
// matchmaking.js
const pending = new Set(); // userIds with an in-flight join/create/joinRoom
async function joinQueue(user, categoryIdRaw) {
  const uid = user._id.toString();
  if (pending.has(uid)) throw socketError('ALREADY_QUEUED', 'Your previous request is still being processed');
  pending.add(uid);
  try {
    assertFree(user);
    const categoryId = await resolveCategory(categoryIdRaw);
    await ensurePlayable(categoryId);
    assertFree(user);                                   // re-check after awaits
    cancelRoom(uid, 'cancelled');
    if (queue.has(uid)) throw socketError('ALREADY_QUEUED', '...');
    let partner = null;
    for (const c of queue.values()) {
      if (c.userId === uid || pending.has(c.userId)) continue;
      if (engine.activeMatchFor(c.userId)) { queue.delete(c.userId); continue; } // stale entry
      if (compatible(c.categoryId, categoryId)) { partner = c; break; }
    }
    if (!partner) { queue.set(uid, entry); ...; return { status: 'queued', categoryId }; }
    queue.delete(partner.userId);
    pending.add(partner.userId);
    try { const live = await startMatch(partner, entry, 'queue'); ... } finally { pending.delete(partner.userId); }
  } finally { pending.delete(uid); }
}
```

and in `engine.createMatch` reserve both users synchronously before the first `await`
(`userMatch.set(uid, 'pending')`), releasing in a `catch`, so a second `createMatch` for the
same user throws `ALREADY_IN_MATCH` even while the first is still awaiting MongoDB. Apply the
same lock to `createRoom` / `joinRoom`.

### RT-2 (Medium, High in test pacing) — Last answer lost when its write is slower than the reveal; `match:finished` can precede the answer's `accepted:true` ack

**Status (12:52 re-run): FIXED.** With A's final write delayed 400 ms: 3/3 answers persisted, `resultScore 300 == liveScoreBroadcast 300`, winner A. Fix: `live.pendingWrites` (`engine.js:179`), drained with `Promise.allSettled` in `finish()` before `finalize()` (`engine.js:255`), `matchedCount` checked with rollback → `MATCH_NOT_ACTIVE` (`engine.js:335-349`).

**Where.** `server/src/game/engine.js:304-323` (in-memory reservation, then
`Match.updateOne(... status:'active' ...)` whose `matchedCount` is ignored), `engine.js:231-243`
(`finish()` does not wait for in-flight answer writes), `server/src/game/resultService.js:16-53`
(outcome computed from the **database copy** of `players[].score`; the new participation gate at :39-50 also reads the database copy of `answers`).

**Reproduced** (`MATCH_REVEAL_MS=150`, the jest default from `tests/setup/jest.setup.js`;
A's final-question write delayed 400 ms). B answers first → `allAnswered` (A's in-memory
reservation exists) → reveal → 150 ms → `finish()` → `finalize()` claims `active → finalizing`.
A's `updateOne` then matches 0 documents (status no longer `active`), nothing is thrown, DB
holds **2/3** of A's answers; result: A `score 0`, `correctCount 0`, **draw** although A answered
correctly in time; A then receives `ack { accepted:true, correct:true, points:150 }` *after*
`match:finished`. With the production reveal of 3 s the write would need to take > 3 s, so the
realistic trigger is the forfeit path (`match:leave` during a question while the opponent's
write is in flight) and CI flakiness of the realtime acceptance tests.

**Fix (server).** Three small changes, all in the engine:
1. Track writes: `live.pendingWrites = new Set()`; wrap the `updateOne` promise, add it to the
   set, delete in `finally`. In `finish()` do `await Promise.allSettled([...live.pendingWrites])`
   **before** `resultService.finalize(...)`.
2. Check the write: `const res = await Match.updateOne(...); if (res.matchedCount === 0) { /* roll
   back exactly like the catch block */ throw socketError('QUESTION_CLOSED', 'Match is closing'); }`
   (also recommended in `docs/DATABASE.md` §5.2).
3. Make the engine authoritative for scores: pass `live.players.map(p => ({ userId, score,
   correctCount }))` into `finalize()` and `$set` them during the CAS claim, instead of trusting
   the replicated DB counters.

### RT-3 (Medium) — `xpBefore` is captured from the handshake-time User document and is stale from the second match onwards

**Status (12:52 re-run): FIXED.** Second match on the same socket: `MatchState.players[A].xp = 60` (fresh), result `before 60, after 100, earned 40`. Fix: `createMatchReserved` reads `User.find({_id:{$in:ids}})` (`engine.js:121-124`).

**Where.** `server/src/game/socket.js:29-30` stores the full `User` doc in `socket.data.user`
once per connection; `matchmaking.js:83,125` carry that object into
`engine.createMatch`, which writes `xpBefore: u.xp` (`engine.js:133, 149`).
`resultService.js:100-101` uses the **fresh** `user.xp` for `xpAfter` but never updates
`player.xpBefore`; `buildResult` (:157) returns the stale value.

**Reproduced.** Same two sockets play two matches back to back. Match 1: `before 0, after 70,
earned 70`. Match 2: `MatchState.players[A].xp = 0` for the whole match, result `before 0, after
110, earned 40` — `xpAfter − xpBefore = 110 ≠ 40`; `tierBefore` (from fresh xp) and `xpBefore`
(stale) can disagree. Visible in the results screen and in `GET /api/matches/:id`.

**Fix (server).** In `createMatch`, load fresh values:
`const fresh = await User.find({ _id: { $in: ids } }).select('username xp').lean()` and use
`fresh.xp` for both the document and `live.players`. Belt and braces: in `finalize`, set
`player.xpBefore = xpBefore` next to `player.xpAfter = xpAfter` (:125). Optionally refresh
`socket.data.user` on `session:ready`.

### RT-4 (Medium) — Waiting player silently dropped from the queue when match creation fails; room host not told the room is gone

**Status (12:52 re-run): FIXED.** Sampling failure → waiting user still queued and receives a second `queue:status queued`; joiner gets the error ack. Fix: re-queue in `joinQueueLocked` catch (`matchmaking.js:116-125`); out-of-band `error` emits removed from `startMatch`.

**Where.** `matchmaking.js:98-99` deletes the partner, then `startMatch` (:57-68) on failure
emits an out-of-band `error` to both and re-throws; the partner is never re-inserted and never
receives `queue:status { status:"left" }`. Same shape for rooms: `rooms.delete(code)` at :150
precedes `startMatch` at :153; the host gets no `room:status cancelled`.

**Reproduced** (sampling made to throw once). Joiner ack: `INTERNAL_ERROR`. Waiting user:
`infoFor().queue === null`, events `session:ready | queue:status:queued | error:INTERNAL_ERROR`
— the lobby still shows "searching" with no way to know it is not.

**Fix (server).** In `startMatch`'s `catch`: if the partner is still online
(`presence.isOnline`) and not in a match, `queue.set(partner.userId, partner)` and emit
`queue:status { status:"queued" }`; otherwise emit `queue:status { status:"left", reason }`. For
rooms, emit `room:status { code, status:"cancelled" }` to the host. Also map engine
`NO_QUESTIONS` to the ack rather than `INTERNAL_ERROR`.

### RT-5 (Medium) — `Number()` coercion turns `null`, `""`, `true`, `[]` into valid answer indexes

**Status (12:52 re-run): FIXED.** `optionIndex:null` → `VALIDATION_ERROR "questionIndex and optionIndex must be integers"`; duplicate after a real answer still `accepted:false, duplicate:true`. Fix: handler passes raw values, no `Number()` (`socket.js` `match:answer`).

**Where.** `socket.js:117-118` (`Number(p.questionIndex)`, `Number(p.optionIndex)`) feeding
`engine.js:278` (`Number.isInteger`). `Number(null) === 0`, `Number('') === 0`,
`Number(true) === 1`, `Number([2]) === 2`.

**Reproduced.** `match:answer { questionIndex:0, optionIndex:null }` →
`{ ok:true, accepted:true, correct:true, points:150 }`. A client bug that sends `null` when the
user has not clicked would silently answer option 0 and burn the player's single attempt.

**Fix (server).** Validate the raw type and do not coerce:

```js
const isIdx = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0;
if (!isIdx(p.questionIndex) || !isIdx(p.optionIndex)) throw new AppError(400, 'VALIDATION_ERROR', 'questionIndex and optionIndex must be non-negative integers');
return engine.submitAnswer({ matchId: p.matchId, userId, questionIndex: p.questionIndex, optionIndex: p.optionIndex });
```

### RT-6 (Low, design note) — A user who just disconnected stays matchable for 3 s

**Status (12:52 re-run): FIXED.** Disconnected waiter is skipped: P's `queue:join` 500 ms after U's disconnect → `queued`. Fix: `presence.isOnline` filter in the partner loop (`matchmaking.js:101`).

**Where.** `socket.js:131-137` (`dropUser` only after `OFFLINE_GRACE_MS`), `matchmaking.js:85-90`
(partner loop ignores presence).

**Reproduced.** U queues and closes the tab; P joins 500 ms later → `status:"matched"`,
`MatchState.players[U].connected === false` from the first snapshot. The match runs; U loses by
timeouts and both still earn XP. Refresh-friendliness is the right goal, but pairing should
prefer online users.

**Fix (server).** Inject `presence` into `createMatchmaking` and `continue` past candidates with
`!presence.isOnline(c.userId)` (leave them queued so a refresh keeps their place).

### RT-7 (Low) — JWT accepted from the query string

**Status (12:52 re-run): FIXED.** `io(url, { query: { token } })` → `connect_error`. Fix: query fallback removed (`socket.js:22-27`).

**Where.** `socket.js:24-26` falls back to `socket.handshake.query.token`. Contract §3.1 specifies
`auth.token`. Reproduced: `io(url, { query: { token } })` connects. Query strings are written to
proxy/access logs and browser history.

**Fix (server).** Drop the query fallback; keep `auth.token` and the `Authorization` header.
(Cross-reference `docs/SECURITY.md`.)

### RT-8 (Low) — Shutdown leaves players and the database uninformed

**Status (12:52 re-run): FIXED.** During a live match `server.close()` → players receive `match:finished {endReason:"abandoned"}` + terminal `match:state` before `transport close`; DB status is `abandoned` immediately. Fix: async `engine.shutdown()` awaited in `server.js close()`.

**Where.** `server/src/server.js:64-72`, `engine.js:414-418`.

**Reproduced.** During a live match `server.close()` → clients get disconnect reason
`"io server disconnect"` and no match event; the Match document stays `status:"active"` until
the next boot's sweep. Meanwhile `GET /api/matches/:id` reports an active match that no process
is running. (On restart the sweep worked: `abandoned`, no XP, `activeMatchId:null`.)

**Fix (server).** Make `engine.shutdown()` async: collect live ids, `await
Match.updateMany({ _id: { $in: ids }, status: 'active' }, { $set: { status:'abandoned',
endReason:'abandoned', finishedAt: new Date() } })`, emit `match:state { status:"abandoned",
phase:"finished" }` to each live match's players, then clear timers. Call it before
`io.disconnectSockets(true)`.

### RT-9 (Low) — `finalize` retry on `finalizing` is unbounded and per-user updates are not atomic

**Status: IN PROGRESS (server).** `resultService.js` is being rewritten as claim → compute → per-user `$inc` guarded by `settledMatchIds` → commit, with `resume()` for matches left in `finalizing` and a bounded wait. Not yet re-verified by the harness; Re-verification follows once the file is stable.

**Where.** `resultService.js:22-31` recurses every 250 ms while the doc is `finalizing`;
:55-130 run `User.updateOne` + `WeeklyScore.updateOne` per player with no transaction or
idempotency marker. A crash between player 1 and player 2 leaves the match `finalizing`
(player 1 credited, player 2 not); any later `finalize` on that id loops forever until the
next boot's sweep marks it `abandoned` (then `buildResult` returns a result with `outcome:null`).

**Fix (server).** Bound the wait (≤ 20 × 250 ms, then return `null`); record `xpAppliedTo:
[userId]` on the match with `$addToSet` and skip already-credited players, so finalisation can
be resumed instead of abandoned (see `docs/DATABASE.md` §5.3 for the schema sketch).

### Residual items after the 12:49 fixes

- RT-9 pending re-verification (see above). RT-10 and RT-11 remain informational.
- Nits still present: `match:<id>` rooms joined but unused; `activeCount = userMatch.size / 2`; `queue:leave` ack ternary.
- New behaviour to document in CONTRACT §3.3: a second matchmaking request while one is in flight
  acks `ALREADY_QUEUED` ("Another matchmaking request is already in progress"); after a failed
  match creation the waiting player receives a fresh `queue:status { status:"queued" }`; a graceful
  shutdown emits `match:finished { result: { endReason:"abandoned" } }` to live matches.

### RT-10 (Info) — `stateFromDoc` for an `active` document not in memory

`engine.js:382-408` returns `phase:"countdown", phaseEndsAt:null` for a DB-active match the
process does not know (only possible before the boot sweep or with two processes). A client
would render an endless countdown. Return a terminal state (`status:"abandoned"`) or trigger
`abandonStale` for that id.

### RT-11 (Info) — `queue:leave` racing a pairing in progress

If U is selected as partner (deleted from the queue at `matchmaking.js:98`) while
`createMatch` awaits MongoDB, U's `queue:leave` acks `{ status:"left", wasQueued:false }` and U
then receives `match:state`. Add to CONTRACT §3.3: *"`match:state` / `session:ready.activeMatchId`
are authoritative; a client that has left the queue must still honour an incoming match."*
(The frontend already navigates on `match:state`.)

### Dead code / nits

- `engine.js:168-172, 371` join sockets to `match:<id>` but all emits use `user:<id>`; remove
  the join or emit to the match room (then one emit instead of two per event).
- `engine.js:412` `activeCount = userMatch.size / 2` is wrong under RT-1 and can be fractional.
- `socket.js:99` `left ? 'left' : 'left'`.

---

## 6. Recommended test additions

1. Same-tick double `queue:join` with one and with two compatible waiters (RT-1).
2. `match:leave` while the opponent's final answer write is delayed (RT-2) — or run the
   realtime suite with `MATCH_REVEAL_MS=0` once the fix lands.
3. Two consecutive matches on one socket: assert `result.xpBefore === previous xpAfter` and
   `xpAfter − xpBefore === xpEarned` (RT-3).
4. `optionIndex: null` must be `VALIDATION_ERROR` (RT-5).
5. Sampling failure → waiting player still queued or receives `queue:status left` (RT-4).

## 7. Production path (beyond the prototype)

Single-process in-memory engine (`engine.js:21-23`). To run more than one instance: persist
`phase`, `questionIndex`, `phaseEndsAt` on the Match document on every transition, use the
Socket.IO Redis adapter for `user:<id>` rooms, move the queue to Redis, and resume (not abandon)
matches on boot from the persisted `phaseEndsAt`. Until then, deploys must drain active
matches or accept `abandoned` results.
