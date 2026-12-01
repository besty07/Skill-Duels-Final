# Logout, Onboarding and UX Gaps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Server-side logout, a first-time welcome flow, and correct loading, empty, error and validation behaviour across SkillDuels.

**Architecture:** A per-user token version revokes sessions for both REST and Socket.IO. The client's `AuthContext` stays the single owner of session state; pages share one error block; a new `/welcome` page is gated by a server flag.

**Tech Stack:** Express, Mongoose, Socket.IO, Jest (server); React 18, React Router 6, TanStack Query 5, Vitest and Testing Library (client). JavaScript only.

**Spec:** `docs/superpowers/specs/2026-12-01-account-and-ux-polish-design.md`

## Global Constraints

- JavaScript only, existing components, styles and libraries. No new dependencies.
- Keep the accessibility standard: labels, focus management, live regions.
- Tokens without a version count as version 0: deploying must not sign anyone out.
- Match rules, scoring and the real-time protocol do not change.
- Not in scope: account deletion, privacy and terms pages, forgot password, email verification, `docs/SECURITY.md` findings, the root `npm test` script.
- Work on branch `feat/account-ux-polish`. **Do not commit or push** until the user asks; each task ends with a checkpoint instead of a commit.
- Do not run `npm install`.

**Test commands**

| Where | Command |
|---|---|
| `server/`, one Jest file | `npx cross-env NODE_ENV=test jest --runInBand --forceExit tests/<file>` |
| `server/`, node suites | `npx cross-env NODE_ENV=test node --test "test/**/*.test.js"` (baseline: 81 pass) |
| `client/`, one file | `npx vitest run <name>` (baseline for the whole suite: 385 pass) |

## Review Focus

- Session restore answered with 429 or 500: the player stays signed in and can retry (Task 5).
- A second tab after sign-out, where the token is already gone from storage: that tab must sign out too (Task 5).
- Sign out while the server is unreachable: the browser still signs out (Task 5).
- Saving onboarding fails, then a profile refresh still says "pending": no redirect loop (Task 6).
- A password of multi-byte characters under 72 characters but over 72 bytes is rejected at sign-up; sign-in is unaffected (Task 2).

---

### Task 0: Branch

- [ ] Run `git switch -c feat/account-ux-polish`. Expected: switched to a new branch, untracked `docs/superpowers/` carried over.

---

### Task 1: Server-side logout

**Files:**
- Modify: `server/src/models/User.js`, `server/src/services/authService.js`, `server/src/routes/auth.js`, `server/src/app.js`, `server/src/server.js`
- Test: create `server/tests/session.test.js`

**Interfaces:**
- Produces: `User.tokenVersion: Number` (default 0); JWT claim `tv`; `authService.revokeSessions(userId): Promise<void>`; `POST /api/auth/logout` (bearer) → `204`, empty body; `runtime.io` set in `server.js`; `authRouter` additionally receives `runtime`.

- [ ] **Step 1: Write the failing tests** using `startTestServer()` from `./setup/testServer`.

```js
test('logout revokes every token of that user, and only that user', async () => {
  const a = await t.registerUser();
  const other = await t.registerUser();
  const second = (await t.api.post('/api/auth/login').send({ email: a.email, password: a.password })).body.token;
  const res = await t.api.post('/api/auth/logout').set(a.auth);
  expect(res.status).toBe(204);
  for (const token of [a.token, second]) {
    const me = await t.api.get('/api/auth/me').set({ Authorization: `Bearer ${token}` });
    expect(me.status).toBe(401);
  }
  expect((await t.api.get('/api/auth/me').set(other.auth)).status).toBe(200);
});

test('a login after logout works', /* login again → 200, new token gets 200 on /me */);

test('logout disconnects open sockets and refuses the old token', async () => {
  const u = await t.registerUser();
  const socket = await t.connectSocket(u.token);
  const gone = new Promise((resolve) => socket.once('disconnect', resolve));
  await t.api.post('/api/auth/logout').set(u.auth);
  await expect(gone).resolves.toBe('io server disconnect');
  await expect(t.connectSocket(u.token)).rejects.toThrow('UNAUTHORIZED');
});

test('a token issued without a version is still accepted', async () => {
  const u = await t.registerUser();
  const legacy = jwt.sign({ sub: u.id, role: 'player' }, t.server.config.jwtSecret, { algorithm: 'HS256', expiresIn: '1h', issuer: 'skillduels' });
  expect((await t.api.get('/api/auth/me').set({ Authorization: `Bearer ${legacy}` })).status).toBe(200);
});

test('logout without a token is 401', /* POST /api/auth/logout → 401, error.code 'UNAUTHORIZED' */);
```

- [ ] **Step 2:** Run `session.test.js`. Expected: FAIL, logout returns 404.
- [ ] **Step 3: Implement.** `signToken` adds `tv: user.tokenVersion || 0`. `authenticateToken` returns `null` when `(payload.tv ?? 0) !== (user.tokenVersion || 0)`. `revokeSessions` uses `$inc`. The route calls it, then `runtime.io?.in(`user:${id}`).disconnectSockets(true)`, then sends 204.
- [ ] **Step 4:** Run `session.test.js`. Expected: PASS.
- [ ] **Step 5: Checkpoint.** All Jest files and the node suites pass.

---

### Task 2: Onboarding flag and password limit (server and validation)

**Files:**
- Modify: `server/src/models/User.js`, `server/src/services/authService.js`, `server/src/routes/auth.js`, `server/src/routes/profile.js`, `client/src/lib/validation.js`, `client/src/pages/auth/Register.jsx`
- Test: create `server/tests/onboarding.test.js`; extend `client/src/__tests__/lib-validation.test.js`

**Interfaces:**
- Produces: `User.onboardingPending: Boolean` (default false); `createUser({ ..., onboardingPending = false })`; `toPublic({ includeEmail, includePrivate, position })` adds `onboardingPending` only when `includePrivate`; `POST /api/profile/onboarding` (bearer) → `204`; client `validateNewPassword(value): string | null`.
- `includePrivate: true` is passed by register, login, `/me`, `GET /api/profile`, and `GET /api/profile/:userId` only when it is the caller's own id. Never by admin routes.

- [ ] **Step 1: Write the failing server tests.**
  - `registration starts onboarding`: register and `/me` and `GET /api/profile` return `onboardingPending: true`.
  - `completing it persists`: `POST /api/profile/onboarding` → 204; `/me` returns `false`.
  - `accounts created internally never see it`: `t.server.authService.createUser(...)` yields `onboardingPending === false`.
  - `hidden from others`: another player and an admin reading `/api/profile/:id`, and `GET /api/admin/users`, get objects without the `onboardingPending` property.
  - `clients cannot set it`: register body with `onboardingPending: false` still yields `true`.
  - `password limit`: `'a'.repeat(72)` → 201; `'a'.repeat(73)` and `'é'.repeat(37)` → 400 with `details.password === 'Password is too long (72 bytes at most)'`.
  - `sign-in is not limited`: for a user whose password hash was set directly to `bcrypt.hash('b'.repeat(100), 4)`, login with that password → 200.
- [ ] **Step 2: Write the failing client tests.**

```js
expect(validateNewPassword('a'.repeat(72))).toBeNull();
expect(validateNewPassword('é'.repeat(37))).toBe('Password is too long (72 bytes at most).');
expect(validateNewPassword('short')).toBe('Use at least 8 characters.');
expect(validatePassword('a'.repeat(100))).toBeNull(); // sign-in unchanged
```

- [ ] **Step 3:** Run both. Expected: FAIL.
- [ ] **Step 4: Implement.** Server uses `Buffer.byteLength(password, 'utf8') > 72`; client uses `new TextEncoder().encode(value).length`. `validateNewPassword` builds on `validatePassword`; only `Register.jsx` switches to it. `register` passes `onboardingPending: true` itself; it does not forward a caller's value.
- [ ] **Step 5:** Run both. Expected: PASS.
- [ ] **Step 6: Checkpoint.** All server suites pass.

---

### Task 3: Error messages and crash screen

**Files:**
- Modify: `client/src/api/http.js`, `client/src/App.jsx`, `client/src/__tests__/api-http.test.js`
- Create: `client/src/components/layout/ErrorBoundary.jsx`
- Test: create `client/src/__tests__/error-boundary.test.jsx`

**Interfaces:**
- Produces: `statusMessage(status: number): string` exported from `api/http.js`; `<ErrorBoundary resetKey={string}>`.

| Status (response without the server's error format) | Message |
|---|---|
| 502, 503, 504 | `The server is unavailable right now. Try again in a moment.` |
| other 5xx | `The server ran into a problem. Try again in a moment.` |
| 404 | `We could not find what you asked for.` |
| 413 | `That request is too large.` |
| 429 | `Too many attempts. Wait a minute and try again.` |
| anything else | `The request could not be completed. Please try again.` |

- [ ] **Step 1: Write failing tests.** Change the two existing assertions (`'Bad Gateway'` and `'Request failed'`) to the 502 and 500 messages above; add one `it.each` over the table; assert a server-written envelope message is unchanged. Boundary tests: a throwing child shows heading `Something went wrong`, a `Reload` button and a `Go to dashboard` link with `href="/dashboard"`; rerendering with a new `resetKey` and a healthy child shows the child.
- [ ] **Step 2:** Run `api-http error-boundary`. Expected: FAIL.
- [ ] **Step 3: Implement.** `code` stays `HTTP_ERROR`. The boundary is a class component with `role="alert"`, resetting in `componentDidUpdate`. `App.jsx` wraps `<Routes>` and passes `location.pathname`.
- [ ] **Step 4:** Run the same. Expected: PASS.
- [ ] **Step 5: Checkpoint.** Full client suite passes.

---

### Task 4: Loading, empty and error states

**Files:**
- Create: `client/src/components/ui/ErrorState.jsx`
- Modify in `client/src/pages/`: `Dashboard.jsx`, `Categories.jsx`, `History.jsx`, `Leaderboard.jsx`, `Profile.jsx`, `MatchReview.jsx`, `Lobby.jsx`, `admin/AdminOverview.jsx`, `admin/AdminCategories.jsx`, `admin/AdminQuestions.jsx`
- Test: create `client/src/__tests__/error-states.test.jsx`

**Interfaces:**
- Produces: `ErrorState({ error, onRetry, retrying, title = 'Could not load this' })`: `role="alert"`, shows `errorMessage(error)` and a `Try again` button.

**Rule for every query block:** pending → skeleton; `isError && !data` → `ErrorState` with `onRetry={query.refetch}` and no empty state; `isError && data` → keep the data plus an error `Alert`; empty state only after a successful empty response.

| Page | Blocks |
|---|---|
| Dashboard | profile (Recent duels), top players |
| Categories, History, AdminCategories | their one list |
| Leaderboard | the active board |
| Profile | 404 → existing "Player not found" screen; other failure without data → `ErrorState`; badge catalog block |
| MatchReview | existing status screen, plus `Try again` unless 403 or 404 |
| Lobby | categories: select hint `Loading categories…` and disabled while pending; on failure an alert with `Try again`; "Any category" quick match stays usable |
| AdminOverview | statistics, categories table |
| AdminQuestions | question list, category list |

- [ ] **Step 1: Write failing tests**, one table-driven case per row with `renderWithProviders` and `mockFetchRoutes`. Failure response: `jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Boom' } }, { status: 500 })`. Assert: `Boom` visible; a `Try again` button; the page's empty-state title absent (`No duels yet`, `No categories yet`, `No duels on record`, `The board is empty`, `No badges yet`, `Board is empty`, `No categories`, `No questions yet`); after switching the route to succeed and clicking, the data appears. Add: Leaderboard with data whose refetch fails still shows its rows and `Boom`; Profile 500 does not show `Player not found`; Lobby failure leaves the find-match button enabled.
- [ ] **Step 2:** Run `error-states`. Expected: FAIL.
- [ ] **Step 3: Implement** `ErrorState` with the existing `.card`/`.empty` classes and `Button`, then apply the table. Where one failed query feeds several blocks, show one error block for it.
- [ ] **Step 4:** Run `error-states`. Expected: PASS.
- [ ] **Step 5: Checkpoint.** Full client suite passes.

---

### Task 5: Client session handling

**Files:**
- Modify: `client/src/api/index.js`, `client/src/context/AuthContext.jsx`, `client/src/context/SocketContext.jsx`, `client/src/components/layout/Guards.jsx`, `client/src/App.jsx`, `client/src/__tests__/auth-context.test.jsx`
- Create: `client/src/components/layout/SessionCacheReset.jsx`
- Test: create `client/src/__tests__/session.test.jsx`

**Interfaces:**
- Consumes: Task 1's `POST /api/auth/logout`.
- Produces: `authApi.logout()` (with `silent401: true`); context `status` gains `'unreachable'`; `logout()` (user sign-out: calls the server, clears locally at once, never throws); `retrySession()`; `verifySession(): Promise<user | null>`; `UnreachableScreen` in `Guards.jsx`; `<SessionCacheReset />` rendered by `App`.

Behaviour:
- The 401 listener and restore-on-401 clear local state only.
- Restore: `ApiError` 401 → anonymous; anything else → `unreachable`, token kept.
- `verifySession`: no stored token → clear local state without a request; otherwise `/me`.
- All three guards show `UnreachableScreen` (heading `Can't reach the server`, buttons `Try again` and `Sign out`).
- `SocketContext`: on disconnect reason `io server disconnect`, and on connect error `UNAUTHORIZED`, call `verifySession()`. After a server disconnect, reconnect if it returns a user.
- `SessionCacheReset` calls `queryClient.clear()` when a defined user id changes, including to none.

- [ ] **Step 1: Write failing tests.** Replace `also signs out on a network failure during hydration` with `keeps the token when the server is unreachable during hydration` (status `unreachable`, token still stored). Then:
  - `it.each([429, 500])` restore responses → `unreachable`, token kept.
  - `retrySession` after the server recovers → `authenticated`.
  - `logout` POSTs `/api/auth/logout` once with `Authorization: Bearer jwt` and signs out before the response resolves.
  - `logout` with a rejecting `fetch` → anonymous, token removed.
  - a 401 from another call → anonymous, and no request to `/api/auth/logout`.
  - `verifySession` with storage emptied → anonymous, `fetch` not called.
  - Socket (mock `@/lib/socket` with a fake emitter): server disconnect with a 401 `/me` → anonymous; with a 200 `/me` → `connect` called again.
  - Guards: `unreachable` renders the screen; `Sign out` leads to anonymous.
  - Cache: after logout, `queryClient.getQueryData(['profile'])` is `undefined`.
- [ ] **Step 2:** Run `session auth-context`. Expected: new tests FAIL.
- [ ] **Step 3: Implement.** Call `authApi.logout()` before clearing the token (the request reads the token synchronously) and swallow its rejection.
- [ ] **Step 4:** Run the same. Expected: PASS.
- [ ] **Step 5: Checkpoint.** Full client suite passes.

---

### Task 6: Welcome flow

**Files:**
- Create: `client/src/pages/Welcome.jsx`
- Modify: `client/src/api/index.js`, `client/src/context/AuthContext.jsx`, `client/src/App.jsx`, `client/src/pages/Dashboard.jsx`, `client/src/styles/pages.css`
- Test: create `client/src/__tests__/welcome.test.jsx`

**Interfaces:**
- Consumes: `user.onboardingPending` and `POST /api/profile/onboarding` (Task 2); `ErrorState` (Task 4).
- Produces: `profileApi.completeOnboarding()`; context `completeOnboarding(): Promise<void>` (never throws). Once called, `user.onboardingPending` reads `false` for that user id until the page reloads, whatever later responses say. Route `/welcome` under `RequireAuth`, outside `AppShell`.

| Step | Heading | Text |
|---|---|---|
| 1 | `How a duel works` | `Two players answer the same timed questions. Each correct answer earns 100 points, plus up to 50 for speed.` |
| 2 | `How you progress` | `A win earns 50 XP, a draw 30 and a loss 15, plus 10 for every correct answer. XP moves you up the rank tiers, and achievements unlock badges.` |
| 3 | `Pick your ground` | Category choice: `Any category` (default) or a category; those with no questions are disabled. |

Controls: `Step N of 3`; `Back` (steps 2 and 3); `Next` (1 and 2); `Find my first duel` (3); `Skip` (all). Each step's heading takes focus. Page has `<main id="main">` and document title `Welcome`.

- [ ] **Step 1: Write failing tests.**
  - dashboard with `onboardingPending: true` ends up on `/welcome`; with `false` or missing it stays.
  - `/welcome` when not pending goes to `/dashboard`.
  - Next/Back move between steps; the heading has focus.
  - finishing with category `cat-1` POSTs once and lands on `/play/cat-1`; with Any, on `/play`.
  - Skip POSTs once and lands on `/dashboard`.
  - failing POST: still reaches `/dashboard`, and stays there after `/api/profile` returns `onboardingPending: true`.
  - category list failure: `Try again` shown and `Find my first duel` still enabled.
- [ ] **Step 2:** Run `welcome`. Expected: FAIL.
- [ ] **Step 3: Implement.** Dashboard reads the flag from `useAuth().user`, after its hooks. Welcome suppresses its own not-pending redirect while it is leaving. Styles use existing tokens.
- [ ] **Step 4:** Run `welcome`. Expected: PASS.
- [ ] **Step 5: Checkpoint.** Full client suite passes.

---

### Task 7: Production security policy

**Files:**
- Modify: `server/src/app.js`, `client/index.html`
- Create: `client/public/theme.js`
- Test: create `server/tests/csp.test.js`

- [ ] **Step 1: Write the failing test.** With `startTestServer({ configOverrides: { SERVE_CLIENT: 'true' } })`, the `content-security-policy` header of `/api/health` has `https://api.fontshare.com` in `style-src`, `https://cdn.fontshare.com` in `font-src`, and `script-src 'self'` without `'unsafe-inline'`. Also read `client/index.html`: every `<script>` has a `src`, and `/theme.js` comes before `</head>`.
- [ ] **Step 2:** Run `csp.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.** Move the inline script's body unchanged into `theme.js`; load it with a plain blocking `<script src="/theme.js">`.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Checkpoint.** `npm run build` in `client/` succeeds and `dist/theme.js` exists.

---

### Task 8: Documentation and end-to-end check

**Files:** Modify `docs/API.md`, `docs/CONTRACT.md`, `client/README.md`

- [ ] Document `POST /api/auth/logout`, `POST /api/profile/onboarding`, `User.onboardingPending` (self only), the `tv` claim, the 72-byte limit and the `/welcome` route; add a CONTRACT change-log entry (v1.4).
- [ ] Run the full gate. Expected: all server Jest files and node suites pass; `npm run lint` in `server/` and `client/` clean; all client tests pass; client build succeeds.
- [ ] Browser click-through against the running app: sign up → welcome → first-duel lobby; sign in again, no welcome; two tabs, sign out in one, the other signs out; stop the server, reload (retry screen, still signed in), restart, `Try again`; unknown URL shows the 404. If no browser is available, say so in the report rather than marking this done.
- [ ] Report `git status`. Do not commit.
