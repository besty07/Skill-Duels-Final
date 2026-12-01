# SkillDuels — client

React 18 + JavaScript (JSX) single-page app built with Vite. It talks to the server over `/api` (fetch, JWT bearer header) and `/socket.io` (socket.io-client, token in the handshake). Project-wide setup, the two-browser demo and the full environment reference are in the [root README](../README.md); this file covers what is specific to the client package.

## Run

```bash
# from the repository root
npm install
npm run dev:client            # Vite dev server on http://localhost:5173

# or inside this folder
cd client
npm run dev
```

The dev server proxies `/api` and `/socket.io` (including WebSocket upgrades) to `VITE_DEV_PROXY_TARGET` (default `http://localhost:4000`), so the browser only talks to port 5173 and no CORS setup is needed. The server must be running for anything past the landing page to work.

If port 5173 is taken Vite picks the next free port (`strictPort: false`); the server's `CLIENT_ORIGIN` only matters when the browser hits the API directly, not through the proxy.

## Scripts

| Script | Command | Notes |
|---|---|---|
| `dev` | `vite` | Dev server with HMR and the API/socket proxy. |
| `build` | `vite build` | Bundles into `dist/`. |
| `preview` | `vite preview` | Serves `dist/` locally (no API proxy — set `VITE_API_URL` or use `SERVE_CLIENT=true` on the server instead). |
| `lint` | `eslint .` | JavaScript, React, React Hooks, React Refresh and `jsx-a11y` rules. |
| `test` | `vitest run` | jsdom + Testing Library; see [Tests](#tests). |
| `test:watch` | `vitest` | |

## Environment

Vite reads `client/.env` (template: [`.env.example`](.env.example)). Only variables prefixed `VITE_` are exposed to the bundle — never place server secrets here.

| Variable | Default | Purpose |
|---|---|---|
| `VITE_DEV_PROXY_TARGET` | `http://localhost:4000` | Proxy target for `/api` and `/socket.io` in `npm run dev`. Development only. |
| `VITE_API_URL` | empty | Absolute API origin for a **built** client hosted on a different origin from the API. Empty means same-origin relative URLs, which is correct for the dev proxy and for `SERVE_CLIENT=true`. If set, add the client's origin to the server's `CLIENT_ORIGIN`. |

## Layout

```
index.html
vite.config.js            @ → src alias, dev proxy, build output, Vitest config
jsconfig.json             @ → src alias for editors
eslint.config.js          flat config incl. eslint-plugin-jsx-a11y
src/
  main.jsx                providers: QueryClientProvider, Theme, Auth, Socket, Toast, BrowserRouter
  App.jsx                 routes + guards; RouteAnnouncer for route-change announcements
  api/http.js             fetch wrapper: API_BASE, Bearer token, error envelope → ApiError, server-time sampling
  api/index.js            endpoint functions (auth, categories, leaderboard, profile, matches, badges, admin)
  lib/socket.js           socket.io singleton, connect/disconnect, acks
  lib/time.js             countdown formatting, clock-offset helpers (serverTime − Date.now())
  lib/validation.js       username / email / password / question / category validators
  lib/rank.js             tier table, progress to next tier
  lib/results.js          result-screen helpers (outcome copy, XP delta)
  lib/storage.js          safe localStorage wrapper (token persistence)
  context/                AuthContext (useAuth, AuthProvider with optional initialState), SocketContext
                          (connection status, session:ready, reconnect feedback), ThemeContext, ToastContext
  hooks/                  useCountdown (driven by phaseEndsAt + offset, never by a local timer alone),
                          useMatch (battle state from match:state / match:score / match:finished), useDocumentTitle
  components/ui/          Button, Field, Dialog, Alert, Primitives (Tag, Stat, Skeleton, EmptyState, ...)
  components/layout/      AppShell (sidebar + topbar + skip link), Guards (RequireAuth, RequireAdmin,
                          RedirectIfAuthed), ConnectionStatus, RouteAnnouncer
  components/battle/      Timer (aria-hidden digits + polite threshold announcements), QuestionCard, ScoreBar
  components/             BadgeGrid, MatchRow, Logo
  pages/                  Landing, auth/{Login,Register,AuthLayout}, Dashboard, Categories, Lobby,
                          Battle, Leaderboard, History, MatchReview, Profile, admin/*, NotFound
  styles/                 tokens.css (light/dark design tokens), base, layout, components, index
  __tests__/              Vitest suites, setup.js, test-utils.jsx (renderWithProviders)
```

## Routes

| Path | Page | Guard |
|---|---|---|
| `/`, `/login`, `/register` | Landing, Login, Register | `RedirectIfAuthed` → `/dashboard` when signed in |
| `/welcome` | Welcome (three steps, shown once to new players) | `RequireAuth`; the dashboard sends new players here |
| `/dashboard` | Dashboard | `RequireAuth` → `/login` (returns you afterwards) |
| `/play`, `/play/:categoryId` | Lobby ("Duel" in the sidebar) | `RequireAuth` |
| `/categories` | Categories | `RequireAuth` |
| `/battle/:matchId` | Live match | `RequireAuth` |
| `/leaderboard` | Leaderboard (Global / This week tabs) | `RequireAuth` |
| `/history`, `/matches/:matchId` | History, match review | `RequireAuth` |
| `/profile`, `/players/:userId` | Own / public profile | `RequireAuth` |
| `/admin`, `/admin/categories`, `/admin/questions` | Admin panel | `RequireAdmin` → `/dashboard` for non-admins |
| `/home` | redirects to `/dashboard` | |
| `*` | NotFound | |

Guards are user-experience only: hiding a page does not authorise anything. The server enforces authentication and the admin role on every API route and socket event.

On screens 1024px and wider the sidebar collapses to an icon rail (remembered per browser); entrance and press animations are in `styles/motion.css` and respect reduced-motion settings.

## How the client talks to the server

- **Auth.** `POST /api/auth/login|register` → `{ token, user }`. The token is kept in `localStorage` and attached as `Authorization: Bearer <token>` by `api/http.js`. On load the app calls `GET /api/auth/me` to restore the session; a `401` clears the token, while any other failure keeps it and offers a retry. **Sign out** calls `POST /api/auth/logout`, which ends the session on every device.
- **Socket.** `lib/socket.js` creates one `socket.io-client` instance with `auth: { token }`. `session:ready` arrives on every (re)connect; if it contains `activeMatchId` the `SocketContext` exposes it, the Lobby shows a **Rejoin match** link to `/battle/:matchId`, and the battle page re-attaches with `match:join` to receive the current `match:state` (reconnect recovery).
- **Countdown.** The server owns every deadline. Each `match:state` carries `serverTime` and `phaseEndsAt`; the client stores `offset = serverTime − Date.now()` and renders `phaseEndsAt − (Date.now() + offset)`. Reaching zero locally changes nothing — the next `match:state` from the server advances the phase.
- **Scores.** `match:score` is applied to the local battle state as soon as it arrives, so the opponent's answer shows up without a refresh.
- **Errors.** API errors are `ApiError { status, code, message, details }`; socket acks are `{ ok: true, … } | { ok: false, error }`. Both map to inline form errors or toasts.

## Tests

```bash
npm test                      # or from root: npm run test:client
```

Vitest with `environment: 'jsdom'`, `globals: true`, Testing Library and jest-dom matchers (`src/__tests__/setup.js`). Test files live in `src/__tests__/` and cover the pure helpers (`lib/*`), the API wrapper, auth context, route guards, UI primitives and `useCountdown`. The socket module is mocked in tests — nothing touches the network.

Current pass/fail status is reported in [`../docs/ACCEPTANCE.md`](../docs/ACCEPTANCE.md); run the suite rather than trusting this file.

## Accessibility and responsiveness

Targets (spec NFR-05/06/07): every control is a real `<button>`, `<a>` or form field with a programmatic label; visible `:focus-visible` rings; a skip link and landmarks in `AppShell`; the timer's digits are `aria-hidden` with a separate polite live region announcing at thresholds; scores announce through one `role="status"` region; route changes are announced and set `document.title`; layouts are checked at tablet widths and `prefers-reduced-motion` is respected. The audit with file-specific findings is in [`../docs/ACCESSIBILITY.md`](../docs/ACCESSIBILITY.md).

## Production build

```bash
npm run build                 # client/dist
```

Deploy `dist/` either behind the Express server (`SERVE_CLIENT=true`, same origin, SPA fallback handled by Express) or on any static host with `VITE_API_URL` pointing at the API and that host's origin added to the server's `CLIENT_ORIGIN`. The app uses `BrowserRouter`, so a static host must rewrite unknown paths to `index.html`.
