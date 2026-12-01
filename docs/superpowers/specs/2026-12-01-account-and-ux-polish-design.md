# Logout, onboarding and UX gaps: design

Date: 2026-12-01 · Status: awaiting approval

## Intent

Close the gaps found when auditing SkillDuels for the basics of a finished product: real login and logout, loading and empty states, clear error messages, form validation, and a first-time user flow.

## Goals

1. Signing out ends the session on the server, not only in the browser.
2. A new player is guided from sign-up to a first duel.
3. Every data screen shows a correct loading, empty or error state, and offers a retry on failure.
4. No raw technical error text and no blank page.

## Non-goals

- Account deletion.
- Privacy policy and terms pages.
- Forgot password and email verification.
- Open findings in `docs/SECURITY.md` and the failing root `npm test` script.

API keys in the frontend and the custom 404 page were checked and need no work.

## Anti-goals

- A returning player is forced through onboarding.
- A short server outage signs players out.
- Existing sessions are signed out merely because this change is deployed.
- Match rules, scoring or the real-time protocol change.

## Approaches

| Decision | Options | Choice and reason |
|---|---|---|
| Logout | Per-user token version (signs out all devices); per-device session list | **Token version.** Small, no new collection. Per-device tracking is more work for little benefit here. |
| Onboarding | Three-step welcome ending in a first duel; dashboard checklist; guided tooltip tour | **Three-step welcome.** Reaches a first duel directly and does not depend on page layout, unlike tooltips. |

## Design

### 1. Logout

- `User` gains `tokenVersion` (number, default 0). Tokens carry it. A token without it counts as 0, so current sessions stay valid.
- `authenticateToken` rejects a token whose version differs from the user's. This covers both the REST API and the socket handshake.
- New `POST /api/auth/logout` (signed in): increments the version, disconnects all of that user's sockets, returns 204.
- Client: **Sign out** calls the endpoint, then clears the token, socket and cached data. If the server cannot be reached, the browser still signs out; the old token then stays valid until it expires.
- Signing out because of a 401 clears local state only and does not call the endpoint.
- Another tab or device whose socket the server disconnects rechecks the session and signs out on 401.
- Cached query data is cleared whenever the signed-in user changes.
- Signing out during a duel does not forfeit it. The match clock keeps running, as with a lost connection.

### 2. Session restore

When the app loads with a saved token, only a 401 signs the player out. Network and server errors show a "Can't reach the server" screen with **Try again** and **Sign out**, keeping the token.

### 3. Onboarding

- `User` gains `onboardingPending` (default false), set to true only by public registration. Existing accounts and seeded or admin accounts never see it. The field is returned only to the user themselves.
- New `POST /api/profile/onboarding` (signed in) sets it to false.
- New page `/welcome`, signed in, without the sidebar:
  1. How a duel works: two players, the same timed questions, 100 points per correct answer plus up to 50 for speed.
  2. Progress: XP (win 50, draw 30, loss 15, plus 10 per correct answer), rank tiers and badges.
  3. Pick a category, or any, then **Find my first duel** (goes to the lobby with it selected).
- **Skip** on every step goes to the dashboard. Finishing and skipping both mark onboarding done. If saving fails, the player still proceeds and may see it again later.
- While pending, opening the dashboard redirects to `/welcome`. A signed-in player whose onboarding is done is redirected away from `/welcome`.
- Back and Next controls, a step indicator, keyboard use and focus on each step's heading.

### 4. Loading, empty and error states

- One shared error block with a message and **Try again**.
- Applies to Dashboard, Categories, History, Leaderboard, Profile, Match review, Lobby categories and the three admin pages.
- Rules per data block: loading shows a skeleton; a failure with no data shows the error block and never the empty state; a failed refresh keeps the old data and shows an alert; the empty state appears only after a successful empty response.
- Lobby gains a loading state for the category list. Quick match stays usable with "Any category" if the list fails.

### 5. Error messages

- Failures without the server's error format (for example a 500 or 502 from a proxy) show a plain sentence chosen by status, not text such as "Internal Server Error". Messages the server writes itself are unchanged.
- An error boundary shows "Something went wrong" with **Reload** and **Go to dashboard** if a page crashes. Moving to another page clears it.

### 6. Form validation

New passwords are limited to 72 bytes, checked in the browser and on the server, because bcrypt ignores anything longer. Sign-in is unchanged, so existing accounts are unaffected.

### 7. Production setup

In the single-server production setup (`SERVE_CLIENT=true`), the content security policy will allow the Fontshare stylesheet and font hosts, and the inline theme script moves to `client/public/theme.js` so the policy no longer blocks it.

## Constraints

- JavaScript only, using the existing components, styles and libraries. No new dependencies.
- Keep the current accessibility standard (labels, focus, live regions).

## Testing

- Tests are written for each behaviour above, on client and server.
- Two kinds of existing test change on purpose: "signs out on a network failure during hydration", and assertions that expect raw status text as an error message.
- All client and server tests, lint and build pass.
- Click-through in a browser: sign up, onboarding, sign out in two tabs, server stopped.
- `docs/API.md` and `docs/CONTRACT.md` record the two new endpoints and the new field.

## Delivery

Work happens on a new branch. Nothing is committed or pushed until asked.

## Left to the builder

Component names, wording of messages and welcome copy, and styling within the existing design tokens.
