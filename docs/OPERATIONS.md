# SkillDuels — Operations, Reliability & Scalability Review

**Scope.** Backend runtime (`server/`): MongoDB schema/indexes, the in-memory match engine, Socket.IO layer, start-up/shutdown, and failure behaviour. Spec references: NFR-01 (no noticeable delay), NFR-02 (responsive as records/users grow), NFR-04 (user-submitted data survives disconnection).

**Method.** Code read at `file:line` plus live experiments against a private `mongod 7.0.14` (the binary cached by `mongodb-memory-server`) and the real server on port 4100. Every number below was measured in the verification environment (2 vCPU, 8 GB, no Docker) and is a *relative* indicator, not a capacity promise. Where a check could not be run it is written as a command for you to run (§8), not as a result.

**Snapshot.** Code as of 12:57 UTC. The engine, result service, models and shutdown path were rewritten *during* this review; each finding in §9 therefore carries a status — **Open**, **Fixed (re-verified live)**, **Fixed (code read only)** or **Partial** — so nobody fixes something twice. Line numbers were re-checked against the snapshot.

Related: `docs/CONTRACT.md` (protocol), `docs/SECURITY.md`, `docs/ARCHITECTURE.md`. 

---

## 1. Runtime topology as built

One Node process owns everything live. There is no shared state outside MongoDB.

| State | Where it lives | Survives process restart? | Shared across 2 processes? |
|---|---|---|---|
| Users, categories, questions, finished matches, weekly scores | MongoDB | yes | yes |
| Live match (phase, timer, in-flight answers) | `engine.js` `matches` Map + one `setTimeout` per match (`engine.js:196`) | **no** → marked `abandoned` at shutdown (`engine.js:454`) or by the next boot (`server.js:48`) | **no** |
| user → active match; "being matched" reservation | `engine.js:27-28` `userMatch`, `pending` | no | no — but the DB now also enforces one active match per user (`Match.js:79`) |
| Matchmaking queue, private rooms (10 min TTL timer) | `matchmaking.js` Maps | no (players re-queue) | **no** — a second node would split the queue |
| Presence (user → socket ids) | `presence.js` | no | no |
| Socket.IO rooms `user:<id>`, `match:<id>` | default in-memory adapter | no | no — needs an adapter |

Answers *are* written to MongoDB before the ack (`engine.js:333-353`), so a restart loses a match's **progress** (timers/phase) but not the **data** needed to settle it.

## 2. Data layer

### 2.1 Indexes — schema vs. what a long-lived database actually has

Mongoose builds schema indexes on boot (`autoIndex` default) but **never drops** ones that were removed from the schema; Mongoose itself recommends disabling automatic index builds in production ([Mongoose guide](https://mongoosejs.com/docs/guide.html)). The review database, booted on three successive code snapshots, now carries both generations side by side — a live example of index drift:

| Collection | In schema now | Stale in the review DB (created by an earlier snapshot, still present) |
|---|---|---|
| users | `usernameLower` U, `email` U, `role`, `{xp:-1, stats.wins:-1, createdAt:1, _id:1}` | `{xp:-1, stats.wins:-1, createdAt:1}` (superseded) |
| matches | `{playerIds:1, finishedAt:-1}`, `{status:1, finishedAt:-1}`, `weekKey`, **`one_active_match_per_user`** (unique on `playerIds`, partial `status:'active'`) | `status_1`, `playerIds_1`, `{playerIds:1, createdAt:-1}` |
| questions | `categoryId`, `isActive`, `{categoryId:1,isActive:1}`, `{categoryId:1,text:1}` U | `text_text` (full-text; admin search uses `RegExp`, `admin.js:166`) |
| weeklyscores | `{userId,weekKey}` U, `{weekKey:1,xpEarned:-1,wins:-1,updatedAt:1,userId:1}` | `{weekKey:1,xpEarned:-1,wins:-1}` (superseded) |

Every stale index is paid for on every write. Fix once, for all environments: call `Model.syncIndexes()` for each model in a deploy/`npm run db:sync` step (it drops non-schema indexes) and set `autoIndex:false` in production (OPS-12). Remaining schema-level hygiene: `users.role_1` is unused and low-cardinality; `questions.categoryId_1` and `isActive_1` are prefixes of the compound index; `matches.weekKey_1` is unused (the weekly board reads `weeklyscores`) (OPS-10).

### 2.2 Query-plan measurements (20 169 users, 5 091 weekly rows)

| Query | Plan | Keys/docs examined | Time |
|---|---|---|---|
| Global leaderboard page 1 (limit 50) | IXSCAN | 50 / 50 | 0 ms |
| Global leaderboard skip 19 900 | IXSCAN | 19 950 | 11 ms |
| `positionOf` for a mid-table user (xp ≈ 10 k) | IXSCAN + count | 5 314 | 9 ms |
| `positionOf` for a **new user (xp 0)** | IXSCAN + count | **20 094** | **35 ms** |
| Weekly page 1 (before the `updatedAt` index fix) | IXSCAN → in-memory SORT | 5 091 | 9 ms — now covered by the new index; re-run §8 step 9 to confirm |

`positionOf` (`leaderboardService.js:11`) is O(number of users ahead) and runs on **register, login, `GET /api/auth/me`, `GET /api/profile`, and `GET /api/leaderboard/global`** (`auth.js:31,41,49`, `profile.js:20`, `leaderboardService.js:42`). New users — the majority at any moment — are the worst case. Under `ab -c 50` the global leaderboard served 33 req/s with p50 1.3 s in the verification environment versus 545 req/s for `/api/health`. First NFR-02 hotspot (OPS-5).

### 2.3 Connection settings (`db/connect.js:10`)

`serverSelectionTimeoutMS: 8000`, `strictQuery:'throw'`, otherwise defaults: `maxPoolSize` 100, `bufferCommands` on with a 10 s `bufferTimeoutMS` ([Mongoose FAQ](https://mongoosejs.com/docs/faq.html)). Observed when Mongo was killed: HTTP requests hung ~8 s then returned 500 (`POST /api/auth/register 500 8008 ms`) while `/api/health` kept answering `200 {"status":"ok","db":"disconnected"}` (`routes/health.js:10`). Mongoose auto-reconnected once `mongod` came back without a restart.

Multi-document transactions are unavailable on the standalone `mongod` that `docker-compose.yml` runs ([MongoDB production considerations](https://www.mongodb.com/docs/manual/core/transactions-production-consideration/)); the code correctly relies on single-document atomic updates plus idempotency markers instead.

## 3. Game loop

### 3.1 Mechanics (`engine.js`)

- One `setTimeout` per match drives countdown → question → reveal → … → finish (`schedule()` `:196`; cleared on every transition and on finish). Timers are `unref()`'d.
- Phase guards make late timer callbacks no-ops, so a timer racing an "all answered" early close cannot double-advance.
- `createMatch` reserves both users in `pending` **synchronously before the first `await`** (`:103-118`), matchmaking serialises per user (`withUserLock`, `matchmaking.js:34`) and skips busy/offline candidates (`:67`), and the DB enforces one active match per user via the unique partial index (`Match.js:79`).
- `submitAnswer` reserves the answer in memory, then persists with a guarded, idempotent `updateOne` using `arrayFilters` (`:333-353`); in-flight writes are tracked in `pendingWrites` and drained before finalisation (`:255`). On write failure the reservation is rolled back and the client gets `INTERNAL_ERROR` to retry.
- 150 ms `DEADLINE_GRACE_MS` absorbs timer jitter (`:17`). Finished matches linger 60 s for late `match:join` (`:282`), then are served from Mongo (`attach()` `:400`).

### 3.2 Measured behaviour (3-question matches, 500 ms countdown/reveal)

| Scenario | Result | Snapshot |
|---|---|---|
| 1 match, both answer immediately | transitions within 1–2 ms of `phaseEndsAt`; ack p50 5 ms, p95 43 ms | 12:37 |
| **40 simultaneous matches** (80 sockets, 240 answers) | all 40 `completed`; ack p50 39 ms, p95 122 ms, max 180 ms; RSS 77 → 120 MB | 12:42 |
| 1 match while **30 users register concurrently** | ack p95 **1 174 ms**; a 500 ms reveal lasted 906 ms; a question both players answered at +300 ms stayed open 1 475 ms | 12:38 |
| Mongo **frozen** (`SIGSTOP`) 14 s mid-match | timers kept advancing; acks stalled **7.7 s p50 / 13.3 s max** with no client feedback; all persisted and the match settled once Mongo resumed | 12:40 |
| Mongo **killed** during finalisation | `finalisation failed`; players got `match:finished` with `result:null`; doc left `status:"active"` indefinitely (still `active` after the server reconnected); no XP | 12:41 (pre-rework; see OPS-2 status) |
| `SIGTERM` mid-match — **pre-rework** | exit in ~10 ms; clients saw `io server disconnect`; no `match:finished`; doc `active` until next boot | 12:39 |
| `SIGTERM` mid-match — **current code** (3 runs) | players received `match:finished {endReason:"abandoned"}`, doc marked `abandoned` before sockets closed, clients saw `transport close` and began reconnecting | 12:53–12:55 |
| Double `queue:join` in one tick with two partners waiting — **pre-rework** | both acks `matched` with different `matchId`s: one user in two live matches | 12:37 |
| Same test — **current code** | ack 1 `matched`, ack 2 `ALREADY_QUEUED`; exactly one `match:state` stream | 12:52 |

The registration-burst stall is `bcryptjs` cost-10 hashing on the event loop (`authService.js:59`, compare at `:84`): one hash ≈ 74 ms CPU; 10 concurrent hashes produced a 737 ms event-loop stall in isolation. Every match timer and socket ack shares that loop.

## 4. Durability & consistency (NFR-04)

Safe today (code read + partly re-verified):

- Answers: written before ack, idempotent per `(userId, questionIndex)`, guarded by `status:'active'`; reconnecting players receive authoritative `match:state` including their own answer.
- Finish: atomic claim `active → finalizing` (`resultService.js:32`), result computed once and persisted on the Match **before** touching users, then per-user `$inc` guarded by a `settledMatchIds` ring (20 ids per user, 50 per weekly row — bounded growth) (`resultService.js:61-200`, guard at `:180`). A crash between any two steps is resumable: `recoverStale()` resumes `finalizing` matches on boot and every 60 s (`server.js:53-59`, `resultService.js:232`). The wait for a concurrent finaliser is bounded (`:41`).
- Shutdown drains: live matches are marked `abandoned` and players notified before sockets close (`engine.js:454`, `server.js:76`). Verified live.
- Boot sweep runs before `listen()` (`server.js:48`).

Still not safe:

1. **Failure *before* the claim is never retried.** If Mongo is unreachable when `finish()` runs, `finalize` throws at the claim, `finish()` logs and emits `result:null` (`engine.js:276-277`), frees the players, and the doc stays `active`. The periodic sweep only resumes `finalizing`, and the boot sweep **abandons** `active` (`resultService.js:248`). Every answer is already durable, so the match is fully settle-able — it just never is. (OPS-2, Partial.)
2. **The boot sweep is global.** `recoverStale` with `onlyOlderThanMs: 0` abandons *every* `active` match in the database, not just those owned by the dead process. Two instances (rolling deploy overlap, horizontal scale) → the newcomer kills the survivor's live matches. (OPS-8, Open.)
3. **Settlement reads `User` state that other matches may be changing.** Streaks/badges are computed from a read (`settle` step 2) and applied with `$inc`/`$set` later; safe while a user can only be in one match (now DB-enforced), so this is a note, not a finding.

## 5. Shutdown, restart and reconnection

Current sequence on `SIGTERM` (`index.js:22-33` → `server.js:73-81`): stop sweep → clear offline timers → clear matchmaking → `engine.shutdown()` (mark live matches `abandoned`, emit `match:finished`) → `io.disconnectSockets(true)` → `io.close()` → `httpServer.close()` → `mongoose.disconnect()` → `exit(0)`. Socket.IO documents that closing only the HTTP server is not enough; `io.close()` is required to drop WebSocket clients ([Socket.IO server API](https://socket.io/docs/v4/server-api/)) — done.

**Reconnection caveat.** Socket.IO clients do *not* auto-reconnect when the disconnect reason is `io server disconnect`, which is what `socket.disconnect()`/`disconnectSockets()` produces ([Socket.IO client docs](https://socket.io/docs/v4/client-socket-instance/)). In a minimal harness `disconnectSockets(true)+close()` gave `io server disconnect` (no reconnect attempt) while `io.close()` alone gave `transport close` (reconnect attempted). In the real server, 3/3 runs after the rework showed `transport close` — the pending `match:finished` writes change the ordering — but the outcome is a race by construction. The React client treats every non-client reason as auto-reconnecting (`client/src/context/SocketContext.tsx:60`). Make it deterministic from both sides (OPS-3).

Other gaps: no hard exit timer around `server.close()` (a stuck `mongoose.disconnect()` or idle keep-alive sockets on Node 18 would hang the exit); no `unhandledRejection`/`uncaughtException` handler that logs and drains; `jest --forceExit` (`server/package.json:13`) masks whichever handle stays open after tests (OPS-11).

## 6. Scalability envelope and blockers

**One process handles comfortably (measured):** 40 concurrent matches / 80 sockets at p95 ack 122 ms and +43 MB RSS. Linear extrapolation puts a few hundred concurrent matches per process within reach *if the event loop is not stalled by hashing*.

**Vertical blockers (fix before adding users):**
- `bcryptjs` on the main thread (OPS-4): a class of 30 logging in together costs ~2.4 s of frozen timers for everyone currently playing.
- `positionOf` on every auth/profile call (OPS-5).
- `authenticateToken` does `User.findById` per HTTP request and per socket connection (`authService.js:92`, `middleware/auth.js:17`, `socket.js:28`) — one Mongo round-trip per request. Fine until Mongo is remote at hundreds of RPS; then cache by `sub` for ~30 s (invalidate on role change) or trust the signed `role` claim.

**Horizontal blockers (2+ processes):**
- Long-polling is enabled (default transports) so the load balancer needs sticky sessions, and cross-process `io.to('user:<id>')` needs the Redis (or another) adapter ([Socket.IO multiple nodes](https://socket.io/docs/v4/using-multiple-nodes/), [Redis adapter](https://socket.io/docs/v4/redis-adapter/)).
- Queue, rooms, `userMatch`/`pending` and live matches are process-local (§1). Two nodes = two queues that never pair. The unique partial index now stops a user being in two *active* matches across nodes — good — but the second node will surface that as a `createMatch` error rather than a clean `ALREADY_IN_MATCH`.
- Boot sweep abandons the other node's matches (§4.2).
- `engine.createMatch` reads `io.sockets.adapter.rooms` to decide `connected` (`engine.js:173`) — local sockets only under an adapter.

Production path, in order of payoff: (1) `ownerId`/`phaseEndsAt` on the Match doc; sweep only own or heartbeat-expired owners and *resume* rather than abandon; (2) Redis adapter + sticky LB or websocket-only transport; (3) queue in Redis (sorted set per category, atomic pop-pair); (4) native `bcrypt`/Argon2 off the main thread. Socket.IO's connection-state recovery is not needed: `session:ready` + full `match:state` already restore the client ([Socket.IO docs](https://socket.io/docs/v4/connection-state-recovery)).

## 7. What the prototype proves vs. what production needs

| Concern | Prototype proves | Production still needs |
|---|---|---|
| Real-time sync (NFR-01) | Server-authoritative phases, ≤2 ms transition jitter, ack p95 ≈ 120 ms at 40 matches | Event loop free of bcrypt; a p95 budget that holds during a login storm |
| Durability (NFR-04) | Every answer durable before ack; settlement idempotent and resumable after the claim; shutdown drains and notifies | Retry/settle when the DB is unreachable *at* the claim; owner-scoped boot sweep |
| Scalability (NFR-02) | Leaderboard page query index-covered at 20 k users; one-active-match invariant enforced in the DB | Cheap rank position; auth caching; adapter + shared queue for >1 node |
| Operability | Health endpoint, SIGTERM drain, boot + periodic recovery sweeps, structured-ish logs | 503 when DB down; hard shutdown timeout; metrics (active matches, queue size, loop lag) |
| Data hygiene | Indexes declared in schemas and match the queries | `syncIndexes()` on deploy to drop stale generations; `autoIndex:false` |
| Tests | Jest + `mongodb-memory-server` end-to-end, **19/19 passing** at the snapshot | Remove `--forceExit` once handles are closed; add the §8 race/shutdown/outage scenarios as tests |

## 8. Pragmatic local smoke & load validation

All commands were run in the verification environment; results are in §2.2/§3.2. Run from the repo root. Use `docker compose up -d mongo` if Docker is available; otherwise the `mongodb-memory-server` binary makes a throw-away instance:

```bash
# 0. Private throw-away mongod (binary is cached by mongodb-memory-server after the first `npm test`)
MONGOD=$(ls ~/.cache/mongodb-binaries/mongod-* | grep -v md5 | head -1)
mkdir -p /tmp/sd-mongo/db && $MONGOD --dbpath /tmp/sd-mongo/db --port 27018 --bind_ip 127.0.0.1 --logpath /tmp/sd-mongo/mongod.log --fork
MONGOD_PID=$(pgrep -f "dbpath /tmp/sd-mongo/db")           # keep this; do not pgrep by port later (it can match the current shell)

# 1. Seed + boot with fast pacing (3 questions, 0.5 s countdown/reveal; question time comes from each question's timeLimitMs)
export MONGO_URI=mongodb://127.0.0.1:27018/skillduels_ops PORT=4100 JWT_SECRET=local-review-secret
export MATCH_COUNTDOWN_MS=500 MATCH_REVEAL_MS=500 MATCH_QUESTION_COUNT=3 LOG_LEVEL=debug
npm run seed -w server
npm start -w server &
SERVER_PID=$(ss -ltnp | grep ':4100 ' | grep -o 'pid=[0-9]*' | cut -d= -f2)   # the node PID actually listening

# 2. Health + tests
curl -s localhost:4100/api/health
npm test -w server                                           # Jest boots its own in-memory mongod

# 3. Indexes actually present (compare with §2.1; stale ones persist across code changes)
node -e "const m=require('mongoose');(async()=>{await m.connect(process.env.MONGO_URI);for(const c of ['users','matches','questions','weeklyscores']){console.log(c,(await m.connection.db.collection(c).indexes()).map(i=>i.name))}await m.disconnect()})()"
```

**Create a short-timer category** (5 s questions so shutdown/outage tests finish quickly):

```bash
TOK=$(curl -s -X POST localhost:4100/api/auth/login -H 'content-type: application/json' -d '{"email":"admin@skillduels.local","password":"Admin123!"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).token')
CAT=$(curl -s -X POST localhost:4100/api/admin/categories -H "authorization: Bearer $TOK" -H 'content-type: application/json' -d '{"name":"OpsTest"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).category.id')
node -e "console.log(JSON.stringify({questions:[1,2,3,4,5].map(i=>({categoryId:'$CAT',text:'OpsTest q'+i,options:['A','B','C','D'],correctIndex:0,difficulty:'easy',timeLimitMs:5000}))}))" > /tmp/bulk.json
curl -s -X POST localhost:4100/api/admin/questions/bulk -H "authorization: Bearer $TOK" -H 'content-type: application/json' --data @/tmp/bulk.json | head -c 60; echo
export CATEGORY_ID=$CAT
```

**Drive real matches through the socket protocol** (`node duel.mjs <url> <pairs> fast|slow|none`):

```js
// duel.mjs — run from repo root so `socket.io-client` resolves
import { io } from 'socket.io-client';
const [base = 'http://127.0.0.1:4100', pairs = '1', mode = 'fast'] = process.argv.slice(2);
const tag = Math.random().toString(36).slice(2, 6);
const stats = { rtt: [], errors: [], finished: [] };
const emit = (s, ev, p) => new Promise((r) => s.emit(ev, p, r));
async function player(i) {
  const body = { username: `ld${tag}${i}`, email: `ld${tag}${i}@t.local`, password: 'Password123!' };
  const { token } = await (await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  const s = io(base, { auth: { token }, transports: ['websocket'] });
  let done; const finished = new Promise((r) => (done = r)); const log = [];
  s.on('match:state', async (st) => {
    log.push(`${new Date().toISOString().slice(11, 23)} ${st.phase} q=${st.questionIndex} endsIn=${st.phaseEndsAt ? st.phaseEndsAt - Date.now() : null}`);
    if (st.phase === 'question' && mode !== 'none') {
      if (mode === 'slow') await new Promise((r) => setTimeout(r, 300));
      const t0 = Date.now();
      const ack = await emit(s, 'match:answer', { matchId: st.matchId, questionIndex: st.questionIndex, optionIndex: 0 });
      stats.rtt.push(Date.now() - t0); if (!ack.ok) stats.errors.push(ack.error.code);
    }
    if (st.phase === 'finished') done(st);
  });
  s.on('match:finished', (p) => stats.finished.push(p.result ? p.result.endReason : 'NULL_RESULT'));
  s.on('disconnect', (r) => log.push(`DISCONNECT ${r}`));
  await new Promise((r) => s.on('session:ready', r));
  return { s, log, finished };
}
const players = []; for (let i = 0; i < Number(pairs) * 2; i++) players.push(await player(i));
const acks = await Promise.all(players.map((p) => emit(p.s, 'queue:join', { categoryId: process.env.CATEGORY_ID || null })));
console.log('queue acks:', acks.map((a) => a.status || a.error?.code).join(','));
await Promise.race([Promise.all(players.map((p) => p.finished)), new Promise((r) => setTimeout(r, Number(process.env.WAIT_MS || 60000)))]);
console.log(players[0].log.join('\n'));
const r = stats.rtt.sort((a, b) => a - b), q = (p) => r[Math.min(r.length - 1, Math.floor(p * r.length))];
console.log(`acks n=${r.length} p50=${q(.5)}ms p95=${q(.95)}ms max=${r.at(-1)}ms errors=${JSON.stringify(stats.errors)} finished=${stats.finished.length} (${[...new Set(stats.finished)]})`);
process.exit(0);
```

```bash
node duel.mjs http://127.0.0.1:4100 1 fast          # smoke: one match end-to-end
node duel.mjs http://127.0.0.1:4100 40 fast         # load: 40 concurrent matches; watch ack p95 and `ps -o rss= -p $SERVER_PID`

# 4. Event-loop stall under a login burst — run while a `slow` duel is in progress; compare ack p95 with the baseline
node -e "const b='http://127.0.0.1:4100',t=Date.now();Promise.all([...Array(30)].map((_,i)=>fetch(b+'/api/auth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'b'+t+i,email:'b'+t+i+'@t.local',password:'Password123!'})}))).then(()=>console.log('30 registrations',Date.now()-t,'ms'))"

# 5. HTTP throughput baseline (ApacheBench)
ab -q -n 1000 -c 50 localhost:4100/api/health | grep -E "Requests per second|99%"
ab -q -n 1000 -c 50 -H "Authorization: Bearer $TOK" localhost:4100/api/leaderboard/global | grep -E "Requests per second|50%|99%"

# 6. Shutdown mid-match: start `WAIT_MS=8000 node duel.mjs ... 1 none`, then after ~3 s
kill -TERM $SERVER_PID
# expect (current code): clients log "DISCONNECT transport close", duel prints finished=2 (abandoned); Mongo doc status=abandoned
npm start -w server &                                # expect no "marked N stale" line, because shutdown already settled them

# 7. DB outage at finalisation: start a `none` duel (≈17 s), and ~1 s before it ends
kill -KILL $MONGOD_PID
# expect today: "finalisation failed" in the server log, clients get result:null, doc stays status:active after mongod restarts (OPS-2)
$MONGOD --dbpath /tmp/sd-mongo/db --port 27018 --bind_ip 127.0.0.1 --logpath /tmp/sd-mongo/mongod.log --fork

# 8. DB hang (not outage): kill -STOP $MONGOD_PID; answer during the freeze; kill -CONT $MONGOD_PID after ~10 s
# expect: acks delayed until CONT, no errors, match settles (OPS-9 is about the silent wait)

# 9. Query plans at scale: insert synthetic users, then explain the hot queries
node -e "const m=require('mongoose');(async()=>{await m.connect(process.env.MONGO_URI);const c=m.connection.db.collection('users');await c.insertMany([...Array(20000)].map((_,i)=>({username:'bulk'+i,usernameLower:'bulk'+i,email:'bulk'+i+'@t.local',passwordHash:'x',role:'player',xp:Math.floor(Math.random()*15000),badges:[],stats:{wins:Math.floor(Math.random()*10)},createdAt:new Date(),updatedAt:new Date()})));const e=await c.find({xp:{\$gt:0}}).explain('executionStats');console.log('positionOf worst case:',e.executionStats.totalKeysExamined,'keys',e.executionStats.executionTimeMillis,'ms');const w=await m.connection.db.collection('weeklyscores').find({weekKey:'2026-W41'}).sort({xpEarned:-1,wins:-1,updatedAt:1}).limit(50).explain('executionStats');console.log('weekly in-memory SORT stage present:',JSON.stringify(w.queryPlanner.winningPlan).includes('\"SORT\"'));await m.disconnect()})()"
```

**Concurrent `queue:join` race** (fixed; keep as a regression check — expect one `matched` + one `ALREADY_QUEUED`): the 30-line script was kept outside the repository.

## 9. Findings

Severity: **High** = data integrity or everyone-affected availability; **Medium** = degrades NFRs under realistic load/failure; **Low** = hygiene. Status reflects the 12:57 UTC snapshot.

| ID | Sev | Status | Where (current lines) | Evidence | Fix / remaining ask |
|---|---|---|---|---|---|
| OPS-1 | High | **Fixed — re-verified live** | `engine.js:103-118` (`pending` reserve), `matchmaking.js:34,67`, `Match.js:79` (unique partial index) | Pre-fix: double `queue:join` → user in 2 live matches. Post-fix: ack 2 = `ALREADY_QUEUED`, one match | None. Suggest keeping the race script as a Jest test |
| OPS-2 | High | **Partial** | `engine.js:276-277` (no retry), `resultService.js:232-255` (sweep resumes only `finalizing`; `:248` abandons `active`) | Mongo killed at finish → doc `active` forever, no XP (reproduced pre-rework; the pre-claim path is unchanged) | In `finish()` retry `finalize` with backoff (e.g. 5× over 30 s). In the 60 s sweep also *settle* `active` matches not in memory whose `startedAt + maxDuration` has passed (`endReason:'completed'`); make the boot sweep do the same instead of abandoning |
| OPS-3 | Medium (was High) | **Partial** | `server.js:77` (`disconnectSockets(true)`), `client/src/context/SocketContext.tsx:60` | Harness: `disconnectSockets(true)` → `io server disconnect`, no reconnect; real server post-rework: `transport close` 3/3 (ordering race) | Server: drop `io.disconnectSockets(true)` — `io.close()` already disconnects everyone and yields `transport close`. Client: on `reason === 'io server disconnect'` call `socket.connect()` after ~1 s |
| OPS-4 | Medium | **Open** | `authService.js:59,84`; `bootstrapService.js` compare/hash | 30 concurrent registrations: match ack p95 1 174 ms; 500 ms phase → 906 ms; 10 hashes = 737 ms loop stall | Native `bcrypt` (libuv threadpool) or `worker_threads` pool for `bcryptjs`; keep the auth rate limits |
| OPS-5 | Medium | **Open** | `leaderboardService.js:11-19`; callers `auth.js:31,41,49`, `profile.js:20`, `leaderboardService.js:42` | 35 ms / 20 094 keys for an xp-0 user on every login/me/profile; 33 req/s under `ab -c 50` | Compute position only on `/leaderboard/global` and `/profile`; cache per user 30–60 s; or materialise rank periodically |
| OPS-6 | Medium | **Open** | `routes/health.js:10` | `200 {"status":"ok","db":"disconnected"}` during outage | 503 + `status:"degraded"` when `dbState() !== 'connected'`; keep a separate liveness path if needed |
| OPS-7 | Medium | **Fixed — code read** | `resultService.js:11-12,41,61-200` (`settledMatchIds` ring guard at `:180`) | Previously multi-write with no idempotency and an unbounded `finalizing` wait | None. Verify with §8 step 7 variant: `kill -STOP` Mongo *after* the claim, then restart the server — the sweep should resume, XP applied once |
| OPS-8 | Medium | **Open** | `resultService.js:248`; `server.js:48` | Boot abandons every `active` match in the DB | Add `ownerId` (boot id) + `lastTickAt` to matches; sweep only own or expired owners |
| OPS-9 | Low | **Open** | `engine.js:333-353`; `db/connect.js:10` | 14 s Mongo freeze → acks silently delayed 13 s | Race the write against ~3 s (`maxTimeMS` or timer); on timeout ack `INTERNAL_ERROR` with `retryable:true`, keep the memory reservation |
| OPS-10 | Low | **Partial** | `User.js:37` (`role` index), `Question.js:9,31` (prefix indexes), `Match.js:70` (`weekKey` index) | §2.1 | Drop the four unused/prefix indexes; history and weekly indexes already fixed |
| OPS-11 | Low | **Open** | `index.js:22-33`; `server/package.json:13` | No hard exit timer; no `unhandledRejection` handler; `--forceExit` | `setTimeout(() => process.exit(1), 10_000).unref()` in `shutdown`; handlers that log then call `shutdown`; run `--detectOpenHandles`, then drop `--forceExit` |
| OPS-12 | Info | **Open** | `db/connect.js`; deploy process | Stale index generations observed in a DB booted on three snapshots; 8 s HTTP hangs during outage | `mongoose.set('autoIndex', false)` in production + `syncIndexes()` deploy step (also drops stale indexes); tune `maxPoolSize`; consider `bufferCommands:false` so requests fail fast |
| OPS-13 | Info | **Fixed — re-verified** | `tests/core.flow.test.js:297` | Was 11/12 (participation gate vs. forfeit expectation); now **19/19** | None |

Not findings (checked and fine): targeted `$push`/`$inc` answer write with `arrayFilters` (no lost update); timers cleared on every path; finished matches evicted after 60 s; boot sweep before `listen()`; `maxHttpBufferSize` 64 KB (`socket.js:15`); explicit `pingInterval`/`pingTimeout`; JSON body limit 200 KB; questions sampled fresh per match (AC-06 independent of caches); Match snapshot `correctIndex` is `select:false` (`Match.js:11`); `settledMatchIds` bounded via `$slice`.
