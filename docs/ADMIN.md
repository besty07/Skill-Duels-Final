# SkillDuels — Admin Workflows & Content QA Audit

**Scope:** FR-08 (skill categories), FR-09 (admin panel to add categories and manage questions), AC-06 (new question available to the next match), NFR-03 (auth + role-based authorisation; no committed credentials) and the §2 goal "adding, editing, and moderating quiz content".
**Method:** code review of `server/src/routes/admin.js`, `server/src/middleware/auth.js`, `server/src/services/{authService,bootstrapService,questionService}.js`, `server/seed/seed.js`, `server/src/game/{engine,matchmaking}.js`, `client/src/pages/admin/*.tsx`, `client/src/lib/validation.ts`; plus an 80-check black-box probe run against a live server instance (ephemeral MongoDB, `NODE_ENV=test`) covering RBAC, validation, AC-06 freshness, answer-field leaks, seed and bootstrap behaviour. Probe script and raw results were kept outside the repository.
**Audited at:** 2026-10-06, final probe run against files as of ~12:55 PDT (80 checks, 4 FAIL). Several issues found in earlier passes were fixed by the code owners while this audit ran — bootstrap promoting pre-registered accounts, missing seed production gate, literal password in `.env.example`, seed promoting a pre-registered account (F-2), `correctIndex` coercion (F-3), stale `.env.example` comment (F-8). They are kept in §6 marked **FIXED** so the probe IDs stay traceable; everything else reflects the current code.

---

## 1. Verdict against Must requirements

| Requirement | Status | Evidence |
|---|---|---|
| FR-08 Organise questions into skill categories | **Met** | `Question.categoryId` (required, indexed) → `Category`; `GET /api/categories` returns active categories with `questionCount` (active questions only); seed ships Technical, Aptitude, Logical Reasoning (45 questions, all pass the admin validator). |
| FR-09 Admin panel to add categories and manage questions | **Met** | `/admin/categories` and `/admin/questions` React pages: create/edit/delete/hide categories; create/edit/delete/hide questions, filter by category/difficulty/status/search, paginate, bulk JSON import. All backed by `/api/admin/**`. |
| AC-06 New question available to the next match in that category | **Met** | `questionService.sample()` runs a `$match … $sample` aggregation against MongoDB at match-creation time; there is no in-process question cache. Probe: a question created via `POST /api/admin/questions` appeared in the very next match's snapshot (`AC06-1`) and in the sampler within 20 draws (`AC06-2`). |
| NFR-03 All endpoints enforce auth + RBAC | **Met for admin surface** | `/api/admin` mounted behind `requireAuth` + `requireRole('admin')` (`app.js:70`). 12 admin routes probed: `401` without a token, `403` with a player token (`RBAC-1`). Role is re-read from the DB on every request (`authService.authenticateToken` → `User.findById`), so promotions and demotions apply immediately without re-login (`ROLE-2`, `ROLE-4`). `register` whitelists `{ username, email, password }`; a `role: 'admin'` body field is ignored (`ESC-1`). `?role=admin` / `X-Role` headers are ignored (`ESC-3`). |
| NFR-03 No credentials in source control | **Partially met — see F-1** | `.env.example` and `docker-compose.yml` no longer contain a literal admin password. `server/seed/seed.js:25` still ships `'Admin123!'` as the default demo admin password (used whenever `ADMIN_PASSWORD` is unset outside production). |
| Answer fields never leak to players mid-match | **Met** | `engine.stateFor()` whitelists `question: { index, text, options, difficulty, timeLimitMs, startedAt, endsAt }`; `correctIndex`/`explanation` appear only in `reveal` (`LEAK-1`). `GET /api/matches/:id` omits `review` while `active`/`finalizing` (`LEAK-2`); non-participants get `403` (`LEAK-4`). The answer ack reveals only the caller's own correctness (`LEAK-3`). `correctIndex` is **not** `select: false` on the schema — safety relies on the explicit DTOs, which is acceptable because every player-facing path uses one (see F-9 for the recommended belt-and-braces test). |

**Blocking Must gaps:** none. **Open non-blocking findings:** 7 (F-1, F-4, F-5, F-6, F-7, F-9, F-10), listed in §6; 3 more (F-2, F-3, F-8) were fixed during the audit and re-verified. The most important open items are the seed inserting fixtures without validation (F-4), `seed:reset` wiping every real player's progress with no guard (F-5), and the committed demo admin password (F-1).

---

## 2. Admin API reference (as built)

All routes are under `/api/admin`, require `Authorization: Bearer <jwt>`, and require the user's **current** DB role to be `admin`. Errors use `{ error: { code, message, details? } }` (`400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`, `409 CONFLICT`). Invalid `:id` values return `400`, not a `CastError` 500. JSON bodies are limited to 200 kB.

### 2.1 Categories

| Method | Path | Body | Behaviour |
|---|---|---|---|
| GET | `/categories` | — | All categories **including hidden** (`isActive: false`), sorted by name, each with `questionCount` = active questions. |
| POST | `/categories` | `{ name, description?, icon?, isActive? }` | `name` trimmed, 2–60 chars; `description` ≤ 300; `icon` ≤ 8 chars; `isActive` boolean. `slug` is generated (`lowercase`, non-alphanumerics → `-`). Duplicate by slug **or** case-insensitive name → `409`. Unknown body fields (`_id`, `slug`, `createdAt`, `questionCount`) are ignored. → `201 { category }`. |
| PUT | `/categories/:id` | any subset | Renaming regenerates the slug and re-checks for clashes (`409`). Setting `isActive: false` hides the category from players and from matchmaking; its questions are kept. → `200 { category }`. |
| DELETE | `/categories/:id` | — | **Hard delete.** Cascades to **every** question in the category, active and hidden, with no `force` flag. Finished matches keep their snapshot (`categoryName`, full question text/options/answers), so history still renders. → `200 { deleted: true, questionsDeleted: n }`. |

### 2.2 Questions

| Method | Path | Body / query | Behaviour |
|---|---|---|---|
| GET | `/questions` | `?categoryId&difficulty&isActive&search&page&limit` | Admin view **includes `correctIndex` and `explanation`**. `page` ≥ 1, `limit` default 20, max 100. `search` is a case-insensitive, regex-escaped substring match on `text` (max 100 chars). `isActive` must be the literal string `true`; any other non-empty value is treated as `false`. Invalid `categoryId`/`difficulty` → `400`. |
| GET | `/questions/:id` | — | `200 { question }` (admin view) or `404`. |
| POST | `/questions` | `{ categoryId, text, options[], correctIndex, difficulty?, explanation?, timeLimitMs?, isActive? }` | See §3 for rules. `categoryId` must exist (`400 details.categoryId` otherwise). → `201 { question }`. |
| POST | `/questions/bulk` | `{ questions: [ …same shape… ] }` | 1–500 items. Every item is validated first; if any fails, **nothing is inserted** and `details` is keyed by array index (`{"1": { correctIndex: "Out of range" }}`). All `categoryId`s must exist. → `201 { inserted, questions }`. |
| PUT | `/questions/:id` | any subset | Partial update with the same rules. If `options` shrink, `correctIndex` (new or existing) is re-checked against the new length (`400` if out of range). `_id`, `createdAt` are ignored. Toggling `isActive` is the moderation primitive. |
| DELETE | `/questions/:id` | — | **Hard delete.** Match history is unaffected (questions are snapshotted into `Match.questions[]` at creation). Running matches are unaffected for the same reason. |

### 2.3 Users & stats

| Method | Path | Body | Behaviour |
|---|---|---|---|
| GET | `/users` | `?search&page&limit` | Lists users with `email` (admin-only field). Never exposes `passwordHash`. |
| PATCH | `/users/:id/role` | `{ role: 'player' \| 'admin' }` | Promote/demote. Self-demotion → `403 "You cannot demote yourself"`. Takes effect on the target's next request (no re-login needed). **There is no UI for this** — it is API-only (`adminApi.users.setRole` exists in the client but no page calls it). No "last admin" guard beyond the self-demotion rule. |
| GET | `/stats` | — | Counts of users / categories / questions / matches, in-memory active matches, online users, queue size. Drives `/admin` overview. |

---

## 3. Validation rules (server — `validateQuestionBody` / `validateCategoryBody`)

| Field | Rule | Probe |
|---|---|---|
| `text` | string, trimmed, 3–500 chars | `Q-10` |
| `options` | array of 2–6 strings, each trimmed, non-empty, ≤ 200 chars, **distinct case-insensitively** (`"A"`/`"a"` rejected) | `Q-3`…`Q-6`, `Q-12`, `Q-19` |
| `correctIndex` | integer ≥ 0 and `< options.length` (checked on create, bulk and update) | `Q-2`, `Q-13`, `Q-21` |
| `difficulty` | `easy \| medium \| hard` (default `medium`) | `Q-8` |
| `explanation` | string ≤ 500 chars (default `''`) | `Q-11` |
| `timeLimitMs` | integer 5000–60000 (default 15000) | `Q-9` |
| `isActive` | boolean (default `true`) | — |
| `categoryId` | 24-hex ObjectId that exists | `Q-7`, `Q-23` |

**F-3 (fixed during audit):** an earlier revision coerced `correctIndex` with `Number(...)`, so `null`, `""`, `false` became `0` and `"1"` / `[2]` were accepted. The current code requires `typeof === 'number' && Number.isInteger` for both `correctIndex` and `timeLimitMs`; all five coercion probes (`Q-14`…`Q-18`) now return `400`. The `Question` schema additionally gained a `correctIndex < options.length` validator (runs on `create`/`save`/`insertMany`, **not** on the seed's `updateOne` — see F-4).

The client mirrors these rules in `client/src/lib/validation.ts` (`validateQuestion`, `validateCategory`) and renders server `details` into field-level errors; `409` is mapped to "A category with that name already exists."

---

## 4. Moderation scope (what exists today)

Goal §2 asks for "adding, editing, and moderating quiz content". Implemented moderation primitives:

| Capability | Mechanism | Verified |
|---|---|---|
| Hide a question from future matches without deleting it | `PUT /api/admin/questions/:id { isActive: false }`; UI "Active/Hidden" toggle (`aria-pressed`) in the questions table. Hidden questions are excluded from `$sample` and from `questionCount`. | `Q-24`, `AC06-1` (hidden marker never sampled) |
| Hide a whole category | `PUT /api/admin/categories/:id { isActive: false }`. Players no longer see it (`MOD-1`); its questions are kept (`MOD-2`); queueing for it returns `NOT_FOUND` rather than silently matching elsewhere (`MOD-3`). | ✓ |
| Review what players saw | `GET /api/matches/:id` for finished matches includes `review[]` with `correctIndex`, `explanation`, and each player's answer. Admins may open any match; players only their own. | `LEAK-2`, `LEAK-4` |
| Prevent empty categories from being played | Matchmaking returns `NO_QUESTIONS` with a human message; "any category" mode picks only categories with ≥ 1 active question. A category with fewer than `MATCH_QUESTION_COUNT` active questions produces a shorter match (min 1). | `EMPTY-1` |
| Correct a live mistake | Editing/deleting a question does **not** affect a match already in progress (snapshot), so a bad question can be fixed for the *next* match immediately (AC-06) without disrupting current ones. | `DEL-1` |

**Not implemented (out of Must scope; document, do not block):** `createdBy`/`updatedBy` audit fields, change history, draft/published states, player "report question" flow, per-question play/accuracy statistics, admin action log, role-management UI.

---

## 5. Seed handling and admin bootstrap

### 5.1 Three ways an admin can come to exist

| Path | Trigger | Behaviour (as built) |
|---|---|---|
| **A. Seed** `npm run seed` → `server/seed/seed.js` | manual | Upserts categories by `slug`, questions by `(categoryId, text)` — idempotent (`SEED-1`: second run inserts 0). Then `upsertUser(DEMO_ADMIN, 'admin')` where `DEMO_ADMIN = { username: ADMIN_USERNAME ?? 'admin', email: ADMIN_EMAIL ?? 'admin@skillduels.local', password: ADMIN_PASSWORD ?? 'Admin123!' }`. In production it throws unless `ADMIN_EMAIL` **and** `ADMIN_PASSWORD` are set, and skips the three demo players. If a user with that email already exists with a different role, the seed promotes it **only if the configured seed password matches that account's password** (proof of ownership); otherwise it logs a warning and leaves the role unchanged (`SEED-2` now passes — F-2 fixed). |
| **B. Env bootstrap** `ADMIN_EMAIL` + `ADMIN_PASSWORD` (+ `ADMIN_USERNAME`) | every server start (`server.js:45` → `ensureAdmin`) | Email free → creates the admin. Email belongs to an existing **admin** → syncs its password to `ADMIN_PASSWORD` (`BOOT-6`). Email belongs to an existing **non-admin** → logs a warning and does nothing (`BOOT-1`…`BOOT-3`). If `ADMIN_USERNAME` is already taken by another account, creation fails with only a warning and the server boots with no admin (`BOOT-5`). |
| **C. Promotion by an existing admin** | `PATCH /api/admin/users/:id/role` | API-only (no UI). Immediate effect. |

`SEED_ON_START=true` runs path A on boot **only when the database has zero categories**, and is forced to `false` (with a warning) when `NODE_ENV=production` (`env.js:58`).

### 5.2 Seed safety properties

| Property | Status |
|---|---|
| Idempotent re-runs | ✓ (`SEED-1`) |
| Fixture quality | ✓ 45/45 questions pass the admin validator (independent Python check `server/data/validate_questions.py` also recomputes every answer). 3 categories; CONTRACT §5 mentions a 4th "General Knowledge" that is not in the bank. |
| Fixtures pass through the same validator as the admin API | ✗ — `Question.updateOne(…, { upsert: true })` runs **neither** `validateQuestionBody` nor Mongoose validators. A fixture with `options: ['a'], correctIndex: 7, timeLimitMs: 999` is inserted silently (`SEED-6`) and would then be served in matches. The Python validator catches this for `server/data/questions.json` only if someone runs it; `server/seed/data/*.json` has no check at all. (F-4) |
| No literal credentials in source | ✗ — `'Admin123!'` and `'Player123!'` in `seed.js:25-30`, documented as demo-only in README. (F-1) |
| Credentials not logged | partial — the seed summary logs `admin@skillduels.local / Admin123!` and the demo player passwords at `info` level in non-production (`SEED-3`). (F-6) |
| Production guard | partial — accounts are gated; `--reset` is **not**. `npm run seed:reset` against any `MONGO_URI` deletes all categories, questions, matches and weekly scores and zeroes **every** user's `xp`, `badges`, `stats` — including real players, not just demo accounts (`SEED-8`). There is no confirmation prompt. (F-5) |

### 5.3 Bootstrap risks in the shipped deployment files

- `docker-compose.yml` (`--profile full`) sets `SEED_ON_START=true` by default while `server/Dockerfile` sets `NODE_ENV=production`, where `SEED_ON_START` is ignored. It also does **not** pass `ADMIN_EMAIL` / `ADMIN_PASSWORD` / `ADMIN_USERNAME` through to the `app` service. Net effect: a fresh `docker compose --profile full up` boots with **no categories and no admin**, and there is no in-container path to create one except `docker compose exec app node server/seed/seed.js` with those variables injected. Additionally the compose default `JWT_SECRET=change-me-in-production` (23 chars) fails the production ≥ 32-char check in `env.js:55`, so without a root `.env` the container exits on start. (F-7)
- `.env.example` previously said the bootstrap "promotes an existing account with that email (and resets its password)"; the comment now matches the code (create if free, sync password of an existing admin, never promote a non-admin). (F-8 — fixed.)

### 5.4 Recommended first-run procedure (local)

```bash
cp .env.example .env            # set a 32+ char JWT_SECRET even locally
docker compose up -d mongo
npm install
npm run seed                    # 3 categories, 45 questions, admin@skillduels.local / Admin123! (demo only)
npm run dev                     # http://localhost:5173 → log in as the admin → /admin
```

For anything reachable by other people: set `ADMIN_EMAIL`, `ADMIN_PASSWORD` (strong), `ADMIN_USERNAME` (unused by anyone else) **before** the first start, leave `SEED_ON_START=false`, and seed content with the same variables exported so the demo password is never used.

---

## 6. Findings

Severity: **High** = exploitable for admin access or silent data loss in a realistic flow; **Medium** = content-integrity or availability defect; **Low** = hardening / UX / documentation. Owners refer to the maintainers of the file; this audit is a review record.

| # | Sev | Where | Finding | Repro / evidence | Recommendation |
|---|---|---|---|---|---|
| **F-1** | Medium | `server/seed/seed.js:23-31` | Literal demo credentials (`Admin123!`, `Player123!`) committed to source. NFR-03 says credentials must not be committed. Production is gated, but any non-production instance that is network-reachable (staging, shared dev, a demo on a laptop hotspot) gets an admin with a publicly known password. | `SEED-4`; README §"Seeding" documents the passwords. | Keep the demo flow but stop shipping a fixed password: when `ADMIN_PASSWORD` is unset, generate a random one (`crypto.randomBytes(9).toString('base64url')`) and print it **once** at the end of the seed; or require `ADMIN_PASSWORD` for the admin account in every environment and keep fixed passwords only for the three demo *players*. |
| F-2 | ~~High~~ **FIXED** | `server/seed/seed.js:78-98` (`upsertUser`) | Earlier revision promoted a pre-registered account with the seed admin email to admin **without** resetting its password — anyone who registered `admin@skillduels.local` (or `ADMIN_EMAIL`) first became admin on the next `npm run seed`. Current code promotes only after `bcrypt.compare(seedPassword, existing.passwordHash)` succeeds; otherwise warns and leaves the role. | First run of `SEED-2`: attacker became admin. Final run: `role=player`, attacker not promoted. | Keep; add the regression test (`SEED-2`) to the server suite. |
| F-3 | ~~Medium~~ **FIXED** | `server/src/routes/admin.js:61-66, 75-80` | Earlier revision coerced `correctIndex`/`timeLimitMs` with `Number()`, accepting `null`/`""`/`false` as `0`. Current code requires a real integer. | First run: `Q-14`…`Q-18` → `201`. Final run: all `400`. | Keep; port `Q-14`…`Q-18` as regression tests. |
| **F-4** | Medium | `server/seed/seed.js:126-145` | Seed upserts via `Question.updateOne({ upsert: true })`, which bypasses `validateQuestionBody` **and** Mongoose validators (no `runValidators`). Invalid fixtures (1 option, out-of-range answer, 999 ms time limit) are inserted and then served to players. `server/seed/data/*.json` (per-category drop-in files) has no validator at all. | `SEED-6`. | Import `validateQuestionBody` from `routes/admin.js` (already exported) and run every fixture through it before upserting; fail the seed with the index and field on the first error. Optionally also pass `{ runValidators: true }`. Wire `python3 server/data/validate_questions.py` into `npm run lint` or CI. |
| **F-5** | Medium | `server/seed/seed.js:103-107`, `server/package.json` (`seed:reset`) | `--reset` wipes all matches, weekly scores and **every user's** XP/badges/stats with no confirmation and no production guard, while the non-reset path *is* production-gated. One mistyped `MONGO_URI` destroys all player progress (NFR-04 "work is not lost"). | `SEED-8`: a real player's `xp` went 777 → 0. | Refuse `--reset` when `config.isProd` unless `--yes-i-mean-production` is also passed; print the target DB name and counts before deleting; consider restricting the user reset to demo accounts only. |
| **F-6** | Low | `server/seed/seed.js:176-184` | Seed logs plaintext passwords (`admin: 'admin@skillduels.local / Admin123!'`, player passwords) at `info` level. Logs are routinely shipped to aggregators. | `SEED-3`. | Log usernames/emails only; print the generated/default password to stdout once, explicitly marked, not through the logger. |
| **F-7** | Medium | `docker-compose.yml:30-36`, `server/Dockerfile:19` | Full-profile compose cannot produce a usable instance on first run: `NODE_ENV=production` disables the `SEED_ON_START=true` it sets, `ADMIN_*` are not passed through, and the default `JWT_SECRET` (23 chars) fails the production length check so the container exits. Result is either a crash loop or an empty app with no admin and no way to make one from inside the container. | Code read: `env.js:54-62`, `index.js:10-16`, compose `environment` block. | Pass `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_USERNAME` (and `NODE_ENV`) through in compose; remove the misleading `SEED_ON_START` default or document a one-shot `docker compose run --rm app node server/seed/seed.js`; make the compose `JWT_SECRET` default fail loudly with a clear message rather than relying on the generic env error. |
| F-8 | ~~Low~~ **FIXED** | `.env.example:53-62` | Comment previously said the bootstrap promotes an existing account and resets its password; it now documents the real behaviour (create if free, sync an existing admin's password, never promote a non-admin, seed reuses the same variables). | Code read vs comment, re-read after fix. | None. |
| **F-9** | Low | `server/src/models/Question.js:15-24`; `server/src/game/engine.js:66-74` | `correctIndex` is not `select: false` (the schema gained a range validator during the audit, but no projection default); answer confidentiality relies entirely on the explicit DTO in `stateFor()` and on `toSummary()` omitting `questions`. Currently correct, but a future `res.json(question)` or `socket.emit('match:state', live)` would leak. | `LEAK-1`/`LEAK-2` pass today. | Add a unit test asserting `JSON.stringify(stateFor(live, uid))` contains no `correctIndex`/`explanation` outside `reveal`, and `JSON.stringify(match.toSummary())` contains neither. Optionally `select: false` with explicit `+correctIndex` in `sample()` and the admin router. |
| **F-10** | Low | `client/src/pages/admin/AdminQuestions.tsx:19,186`; `AdminCategories.tsx:210` | (a) New-question form pre-selects option 1 as correct (`correctIndex: 0`) and removing the correct option silently re-points to option 1 — an admin who never chooses an answer still gets a valid save. (b) Category delete confirm says "*N active* questions will be deleted" but the server deletes hidden questions too, so the number can be lower than what is actually removed. | Code read; `DEL-2` deleted 9 while `questionCount` showed active only. | (a) Initialise `correctIndex: -1` and set it to `-1` when the correct option is removed; `validateQuestion` already produces "Mark which option is correct." for `-1`. (b) Show total questions in the category (`GET /api/admin/questions?categoryId=&limit=1` → `total`) or word it "all N questions, including hidden ones". |

### Verified non-issues (closed during the audit)

- Pre-registered account with `ADMIN_EMAIL` is **not** promoted by `ensureAdmin` (`BOOT-1`…`BOOT-3`) — fixed by the backend owner mid-audit.
- Pre-registered account with the seed admin email is **not** promoted by the seed unless the seed password matches (`SEED-2`) — F-2 fixed mid-audit.
- `correctIndex` / `timeLimitMs` must be real integers (`Q-14`…`Q-18`) — F-3 fixed mid-audit.
- Seed refuses demo accounts in production and honours `ADMIN_*` (`SEED-5`).
- Self-demotion blocked (`ROLE-3`); demoted admin loses access on the next request (`ROLE-4`); promoted user gains access without re-login (`ROLE-2`).
- Category slug/name clashes (`"Technical!"` vs `"Technical"`) return `409`, not an `E11000` 500 (`CAT-3`).
- Shrinking `options` below the stored `correctIndex` is rejected (`Q-21`).
- Deactivated category: hidden from players, questions kept, queueing returns `NOT_FOUND` rather than silently matching another category (`MOD-1`…`MOD-3`).
- Empty category → `NO_QUESTIONS` ack, no crash (`EMPTY-1`).
- Hard deletes of questions/categories do not break finished-match review (`DEL-1`, `DEL-3`).
- Bulk import is all-or-nothing with per-index errors (`Q-29`).
- Regex metacharacters in `?search=` are escaped (`Q-28`); `limit` is capped at 100 (`Q-26`).
- `GET /api/admin/users` never returns `passwordHash` (`ROLE-6`).
- Client admin pages type-check (`tsc -b --noEmit` exit 0); every input has a `<label>`/`aria-label`; the correct-answer picker is a `<fieldset>`/`<legend>` radio group; destructive actions have a confirm dialog (NFR-07, NFR-05).

---

## 7. Admin UI walkthrough (what an admin can do today)

1. **Sign in** with an admin account. The sidebar shows an "Admin" section (Overview, Categories, Questions) only for `role === 'admin'`; a player hitting `/admin` directly is redirected to `/dashboard` by `<RequireAdmin>` — this is UX only, the API enforces the role.
2. **Overview** (`/admin`): counts of users, categories, questions, active/finished matches, online users, queue size.
3. **Categories** (`/admin/categories`): table of all categories incl. hidden, with slug, status tag and a question-count link into the filtered questions list. "New category" and the pencil icon open a modal (`Name`, `Description`, `Icon`, "Visible to players" checkbox). Server `409` and field errors are shown inline; success shows a toast. Trash icon opens "Delete X?" with the cascade warning and a "Keep it" default.
4. **Questions** (`/admin/questions`): filters (category, difficulty, status, search) stored in the URL; paginated table showing text, category, difficulty, time limit, "N options · answer: …", and an Active/Hidden toggle button. "Add question" opens a modal with category select, question text, 2–6 option rows each with a "correct" radio, add/remove option, difficulty, explanation, time limit, visibility. "Import JSON" accepts an array (or `{ questions: [...] }`) and applies the current category filter as default `categoryId`. Success toast on create says "It is available to the next duel in its category" (AC-06).
5. **Users / roles**: no UI. Use `PATCH /api/admin/users/:id/role` with an admin token.

---

## 8. Open questions

- **Contract owner:** CONTRACT §5 promises a "General Knowledge" category and "≥ 15 questions each" for 4 categories; the bank has 3 categories. Update the contract or add the category.
- **Backend owner:** confirm intended semantics for F-2 (refuse vs promote-and-reset) so the seed and `ensureAdmin` agree.
- **Ops/README owner:** F-7/F-8 wording; consider documenting `docker compose run --rm -e ADMIN_EMAIL=… -e ADMIN_PASSWORD=… app node server/seed/seed.js` as the one-shot admin creation for the full profile.
- **API tests owner:** the probe cases `Q-14`…`Q-18`, `SEED-2`, `SEED-6`, `SEED-8` are ready to port as regression tests once F-2/F-3/F-4/F-5 are fixed.
