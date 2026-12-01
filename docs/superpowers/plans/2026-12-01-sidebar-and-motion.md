# Collapsible Sidebar and Motion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sidebar that collapses to an icon rail, and restrained CSS motion across the site.

**Architecture:** `AppShell` owns the collapsed state and puts one class on `.shell`; all visuals are CSS. Motion lives in one new stylesheet, built on the existing tokens.

**Tech Stack:** React 18, plain CSS, Vitest and Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-01-sidebar-and-motion-design.md`

## Global Constraints

- No new dependencies. JavaScript and CSS only.
- Desktop means `min-width: 1024px`; below it the drawer behaves as today.
- No new animation inside `.battle`.
- Use `--duration-fast` (140ms), `--duration-base` (220ms), `--duration-slow` (420ms), `--ease-out`, `--ease-in-out`.
- Respect `prefers-reduced-motion`, including animation delays.
- Branch `feat/sidebar-and-motion`. **Do not commit or push** until the user asks. Do not run `npm install`.
- Gate (from `client/`): `npm run lint`, `npx vitest run` (baseline 457 pass), `npm run build`.

## Review Focus

- Collapsed on desktop, then the window narrows below 1024 px: the drawer shows full labels.
- Storage unavailable or holding junk: the sidebar starts expanded and toggling still works.
- Reduced motion: lists are visible at once, with no delay.
- Short screen with the admin section: every rail item can still be reached.
- Hover on an animated card after it has entered: the hover lift still works.

---

### Task 1: Collapsible sidebar

**Files:**
- Modify: `client/src/components/layout/AppShell.jsx`, `client/src/lib/storage.js`, `client/src/styles/layout.css`
- Test: create `client/src/__tests__/sidebar.test.jsx`

**Interfaces:**
- Produces: `SIDEBAR_KEY = 'skillduels.sidebar'` in `lib/storage.js`, stored values `'collapsed'` or `'expanded'`; class `is-collapsed` on `.shell`; `data-testid="button-collapse-sidebar"`; every sidebar label wrapped in `<span className="nav-label">`.

- [ ] **Step 1: Write failing tests** (render `AppShell` with `renderWithProviders`; stub `window.matchMedia` to choose desktop or drawer).
  - desktop: a button named `Collapse sidebar` with `aria-expanded="true"` and `aria-controls="sidebar"`; clicking adds `is-collapsed` to `.shell`, renames it `Expand sidebar`, sets `aria-expanded="false"`, stores `collapsed`; clicking again reverses all four.
  - stored `collapsed` → starts collapsed; stored `banana` → starts expanded.
  - collapsed: links `Dashboard`, `Leaderboard` and the `Sign out` button are still found by accessible name.
  - drawer width: no collapse button, no `is-collapsed` even when `collapsed` is stored.
  - narrowing a collapsed desktop (fire the media query `change`) removes `is-collapsed`.
  - admin: the admin links remain when collapsed.
- [ ] **Step 2:** Run `npx vitest run sidebar`. Expected: FAIL, no button.
- [ ] **Step 3: Implement.** State initialises from `storage.get(SIDEBAR_KEY) === 'collapsed'`; the class applies only when `!drawerMode`. CSS under the desktop media query: rail width 4.5rem; transition `grid-template-columns`; `.nav-label` becomes a `position: fixed` tooltip (so the sidebar's scrolling does not clip it) shown on `:hover` and `:focus-visible`, never `display: none`; footer buttons stack as icons.
- [ ] **Step 4:** Run `npx vitest run sidebar layout-components`. Expected: PASS.
- [ ] **Step 5: Checkpoint.** Gate passes.

---

### Task 2: Motion

**Files:**
- Create: `client/src/styles/motion.css`
- Modify: `client/src/styles/index.css` (import it after `pages.css`), `client/src/styles/base.css`, `client/src/pages/Welcome.jsx`
- Test: create `client/src/__tests__/motion.test.jsx`

**Interfaces:**
- Produces: classes `step-panel step-forward` / `step-panel step-back` on a wrapper keyed by step index in `Welcome`.

Rules for `motion.css`:

| Target | Motion |
|---|---|
| `.page:not(.battle)` | rise 10px and fade, `--duration-slow` |
| children of `.grid-stats`, `.category-grid`, `.match-list` | same, delayed 40ms per item, delay capped from the 8th item |
| `.leaderboard-table tbody tr` | fade only, same delays |
| `.progress-bar` | fill from width 0 |
| `.btn:active` outside `.battle` | `scale(0.97)` |
| `.step-forward`, `.step-back` | slide 16px from the right or left and fade |

Entrance animations use `animation-fill-mode: backwards`, so hover transforms still apply afterwards.

- [ ] **Step 1: Write failing tests.**
  - Welcome: first step panel has `step-forward`; after `Next` still `step-forward`; after `Back` it has `step-back`; the new heading has focus.
  - Stylesheet checks (read the files): `index.css` imports `motion.css`; the reduced-motion block in `base.css` sets `animation-delay: 0s !important`; no selector in `motion.css` targets `.battle` except inside `:not(...)`; every `animation` entrance rule uses `backwards`.
- [ ] **Step 2:** Run `npx vitest run motion welcome`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** Run the same. Expected: PASS.
- [ ] **Step 5: Checkpoint.** Gate passes.

---

### Task 3: Browser check and docs

**Files:** Modify `client/README.md` (one line on the collapsible sidebar)

- [ ] Against a throwaway server serving the built client, in a headless browser: rail is 72px and the content widens; a focused rail link shows its name inside the viewport and unclipped; reload keeps the rail; at 390px the drawer shows full labels; at 1280×560 as admin every rail item can be scrolled to; with reduced motion emulated, list items are fully opaque immediately; a card still lifts on hover; no page errors.
- [ ] Look at screenshots of expanded, collapsed, tooltip, dashboard and welcome.
- [ ] Gate passes. Report `git status`. Do not commit.
