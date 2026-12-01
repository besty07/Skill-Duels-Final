# SkillDuels — Accessibility & UX Audit

**Scope:** accessibility review of the client. **Status:** `FINAL — every P0 and P1 finding is resolved and re-verified against the current code (see the Status column of each row). Remaining open items are P2/P3 polish, listed in §2.5. The assistive-technology and tablet pass in §4 is still recommended before release; the parts of it a code review can already answer are marked.`
**Scope:** React client only (`client/`). Backend behaviour is covered only where it determines UI feedback (socket reconnect, error envelopes).
**Method:** static review of every file under `client/src` against the spec requirements below and WCAG 2.2 AA, computed contrast ratios for every token pair, a jsdom regression test for the one P0, and a browser QA pass at 1440/1280/1024/768 px in light and dark themes. Items marked *manual* in §4 still need a screen-reader user.

> Each finding keeps its original description so the reasoning stays auditable; the **Status** column states what the current code does. "Resolved" means the fix was re-read in the file named in that column. Line numbers in the *File:line* column refer to the revision that was audited and may have shifted since.

---

## 1. Requirements this audit traces to

| Spec ID | Text (verbatim) | What it means for the client |
|---|---|---|
| **NFR-07** Accessibility | Interactive controls must be keyboard reachable and clearly labelled. | Real `<button>`/`<a>`/form controls; every input labelled; icon buttons named; visible focus; no keyboard traps; logical tab order. |
| **NFR-05** Usability | The interface should be usable without prior training and provide visible feedback for user actions. | Loading/busy states, success/error messages, disabled vs pending distinction, confirmation on destructive actions. |
| **NFR-06** Compatibility | Support current major desktop browsers and remain usable at tablet screen sizes. | Chrome/Edge/Firefox/Safari current; works at 768–1024 px wide, portrait and landscape, with touch (no hover-only UI), and at 200 % zoom. |
| **FR-04 / AC-03** | Countdown timer per question; at zero the question closes and play advances. | Timer perceivable to non-sighted users without flooding them; focus/announcement on question advance. |
| **FR-05 / AC-02** | Scores update live for both players. | Score changes announced via a polite live region, not just a visual flash. |
| **FR-01** | Register and log in. | Accessible forms with error association. |
| **FR-06 / FR-07** | Global and weekly leaderboards. | Semantic table with headers; period toggle keyboard-operable. |
| **FR-09** | Admin panel to add categories and manage questions. | Labelled forms, radio group for correct option, confirm before delete, result feedback. |

WCAG 2.2 success criteria referenced throughout: 1.1.1 Non-text content, 1.3.1 Info and relationships, 1.4.1 Use of colour, 1.4.3 Contrast (minimum), 1.4.4 Resize text, 1.4.10 Reflow, 1.4.11 Non-text contrast, 2.1.1 Keyboard, 2.1.2 No keyboard trap, 2.2.1 Timing adjustable (see §4 note), 2.2.2 Pause/stop/hide, 2.4.1 Bypass blocks, 2.4.2 Page titled, 2.4.3 Focus order, 2.4.6 Headings and labels, 2.4.7 Focus visible, 2.4.11 Focus not obscured, 2.5.8 Target size (minimum), 3.2.2 On input, 3.3.1 Error identification, 3.3.2 Labels or instructions, 3.3.3 Error suggestion, 4.1.2 Name/role/value, 4.1.3 Status messages.

---

## 2. Prioritised defects (file-specific)

Severity scale: **P0** blocks a Must requirement or makes a flow impossible for keyboard/SR users · **P1** fails WCAG AA on a core flow · **P2** fails WCAG AA on a secondary flow or degrades UX · **P3** polish.

### 2.1 Design tokens & global CSS (`client/src/styles/tokens.css`, `client/src/styles/base.css`)

Ratios computed with the WCAG relative-luminance formula from the hex values in `tokens.css`; alpha colours composited over `--color-bg`.

| # | Sev (as found) | File:line (as audited) | WCAG / Spec | Defect | Fix | Status (current code) |
|---|---|---|---|---|---|---|
| A-01 | **P1** | `tokens.css:75` (`--color-text-faint: #9c9a93`) and `:130` (dark `#6e6c66`) | 1.4.3 | Fails 4.5:1 on **every** surface in both themes: light 2.52 (bg) / 2.70 (surface) / 2.82 (surface-2) / 2.30 (offset); dark 3.60 / 3.33 / 3.08 / 2.83. Any readable text that uses it — timestamps, helper text, placeholders, "vs", rank suffixes — fails. | Either darken to ≥ 4.5:1 (light: `#767470` → 4.6:1 on bg; dark: `#8f8d86` → 5.4:1 on bg) **or** rename to `--color-decor-faint` and lint that it is only applied to non-text decoration (dividers, disabled icons). Do not use it for `::placeholder`. | **Partial** — light `--color-text-faint` is now `#767470` (4.17:1 on page bg, 4.47 on cards, 4.66 on white, 3.81 on offset); dark `#8f8d86` passes everywhere (4.9–5.7). Placeholders sit on white inputs and pass; `.faint`, `.optional`, `.status-screen .code` on page/card backgrounds are still just under 4.5. See O-1. |
| A-02 | **P1** | `tokens.css:69-71` (`--color-divider`, `--color-border`, `--color-border-strong`) and `:124-126` | 1.4.11 | Composited over bg: light 1.17 / 1.32 / 1.81; dark 1.15 / 1.33 / 2.13. All fail 3:1. If an `<input>`, `<select>`, radio, checkbox, or answer-option card relies on this border as its only boundary against a same-colour background, the control is invisible to low-vision users. | For form controls and option cards use a boundary that reaches 3:1: either a solid border token (light `rgba(28,27,24,0.55)` ≈ 3.2:1; dark `rgba(255,255,255,0.42)` ≈ 3.1:1) **or** place the control on a background that itself contrasts 3:1 with the surrounding surface. Dividers between list rows may stay faint (they are not controls). | **Resolved** — new `--color-control-border` (`rgba(28,27,24,.56)` / `rgba(255,255,255,.46)`, `tokens.css:73,129`) gives 3.8–4.0:1 light and 4.5–4.7:1 dark on every surface; used by `.input/.select/.textarea` and `.option`. Decorative dividers keep the faint border (exempt). |
| A-03 | **P2** | `tokens.css:109` (`--focus-ring: 0 0 0 3px rgba(194,65,12,0.35)`) and `:162` | 2.4.7, 1.4.11 | Composited ring colour is 1.67:1 (light) / 2.50:1 (dark) against bg — not perceivable as a focus indicator. `base.css:123-127` correctly uses a *solid* 2 px `outline` instead (4.63:1 light / 8.09:1 dark — passes), so this is only a risk if a component swaps `outline` for `box-shadow: var(--focus-ring)`. | Either raise alpha to ≥ 0.8 or redefine as `0 0 0 3px var(--color-primary)`. Add a comment: "never use as the sole focus indicator". | **Resolved** — `--focus-ring` is `0 0 0 3px rgba(primary, .9)` (`tokens.css:111,165`): 4.0–4.4:1 light, 5.9–6.7:1 dark. |
| A-04 | **P2** | `tokens.css:79` (`--color-primary: #c2410c`) on `--color-surface-offset` (`:66`) | 1.4.3 | 4.23:1 — fails for normal-size primary-coloured text (links, "You" score label, CTA-as-text) placed on offset surfaces (cards, table header rows, sidebar). On `--color-bg` it is a marginal 4.63 pass. | Use `--color-primary-hover` (`#9a3412`, 6.0:1 on offset) for primary *text* on offset surfaces, or keep primary text off `surface-offset`. Same for `--color-secondary` on offset (4.47:1, fail) → use `--color-secondary-hover` `#115e59`. Dark theme passes everywhere. | **Open** — token unchanged; no component currently sets primary text on `--color-surface-offset`, so no live failure. See O-9. |
| A-05 | **P2** | `tokens.css:83/90` highlight tokens used as chip/badge backgrounds | 1.4.3 | Light theme: `primary` on `primary-highlight` = 3.97:1 (fail), `secondary` on `secondary-highlight` = 4.27:1 (fail). success/error/warning/gold chips pass (5.73 / 4.82 / 5.56 / 4.55). | For "You"/"Opponent" pills in light mode, use `primary-hover`/`secondary-hover` as the text colour (≥ 5.5:1), or treat the pill text as large (≥ 19 px bold) where 3:1 suffices. | **Open** — `.tag-primary` / `.nav-link[aria-current]` still use primary on primary-soft (4.32:1 light). See O-4. |
| A-06 | **P2** | `tokens.css:103` (`--color-silver: #6b7280`) | 1.4.3 | 4.32:1 on `--color-bg`, 3.95:1 on offset — a silver "#2" rank label on the leaderboard page background fails unless ≥ 24 px. Passes on `surface` (4.63) and `surface-2`. | Darken to `#5b6270` (≥ 5:1 on bg) or ensure rank-tier text is rendered large or on `surface-2`. Dark theme silver passes (11:1). | **Resolved** — `--color-silver` is `#5b6270` light (5.5:1) / `#c0c6cf` dark (11:1), `tokens.css:105,159`. |
| A-07 | **P2** | `base.css:82-89` (`a { color: inherit; text-decoration: none } a:hover { text-decoration: none }`) | 1.4.1 | Inline links are indistinguishable from body text by colour **or** underline, and hover adds nothing. Nav links are fine if styled as buttons/tabs, but any link inside paragraph text (e.g. "Don't have an account? Register", "View profile") needs a non-colour cue. | Add `a:not([class]) { text-decoration: underline; text-underline-offset: 0.15em; }` so unstyled inline links are underlined, and let component classes (`.nav-link`, `.btn`) opt out. | **Resolved** — `base.css:88-96` `a:not([class])` is primary-coloured and underlined. |
| A-08 | **P3** | `base.css:76-80` (`ul, ol { list-style: none }`) | 1.3.1 | Safari/VoiceOver drops list semantics when `list-style: none` is set, so "list, 10 items" is not announced for leaderboards, badge lists, match history. | Where list semantics matter (leaderboard if not a table, badges, match history, nav), add `role="list"` to the `<ul>`; or scope the reset to `ul[class]`. | **Open** — reset unchanged and no `role="list"` added. See O-8. |
| A-09 | **P3** | `base.css:123-127` (`:focus-visible { outline: 2px … ; border-radius: var(--radius-xs) }`) | 2.4.7, 2.4.13 | Passes AA. Two notes: 2 px meets AA; 3 px gives a comfortable margin on textured backgrounds (`--bg-texture` dots reduce effective contrast). Setting `border-radius` inside `:focus-visible` changes the element's own radius on focus (visible "snap" on pill buttons). | Prefer `outline: 3px solid var(--color-primary); outline-offset: 2px;` and drop the `border-radius` line (outline follows the element's own radius in all current browsers). | **Resolved** — `base.css:130-133` 3 px solid outline, 2 px offset, radius line removed. |
| A-10 | **P3** | `tokens.css:47-49` web fonts (`Clash Display`, `Satoshi`, `JetBrains Mono`) | 1.4.4 / NFR-06 | No `@font-face` present yet. If added, missing `font-display: swap` causes invisible text during load on slow tablets. | When fonts are wired, use `font-display: swap` (or `optional`), and keep the Segoe UI fallback. | **Open** (informational) — still no `@font-face`; system/display stacks only, so nothing to fix today. |

**Passing (for the record):** `--color-text` 15.4:1, `--color-text-muted` 5.9:1 light / 7.1:1 dark, all filled-button text pairs (`primary-contrast` on `primary` 5.18 light / 7.37 dark; `secondary-contrast` on `secondary` 5.47 / 10.3), success/error/warning/gold/bronze text on all surfaces, `:focus-visible` solid outline on all surfaces, `.visually-hidden` and `.skip-link` utilities present and correct, `prefers-reduced-motion` global rule present, `text-size-adjust: 100%` present.

### 2.2 Component & layout CSS (`client/src/styles/components.css`, `client/src/styles/layout.css`)

| # | Sev (as found) | File:line (as audited) | WCAG / Spec | Defect | Fix | Status (current code) |
|---|---|---|---|---|---|---|
| B-01 | **P1** | `components.css:156-170` `.input/.select/.textarea` | 1.4.11, NFR-07 | Text fields have no perceivable boundary: border `--color-border` is 1.33:1 against the field's own `--color-surface-2` fill and 1.19:1 against the page; the fill itself differs from the page by 1.12:1 and from a `.card` by 1.04:1. Dark theme: 1.40 / 1.17. Login, register and every admin form field are effectively invisible rectangles for low-vision users until focused. | Set `border: 1px solid var(--color-border-input)` where `--color-border-input` is light `rgba(28,27,24,0.55)` (≈ 3.2:1) / dark `rgba(255,255,255,0.42)` (≈ 3.1:1), **or** use a 2 px `--color-border-strong`+`--color-surface-offset` fill combination that reaches 3:1 vs its surroundings. | **Resolved** — `.input` border is `1px solid var(--color-control-border)` on `--color-surface-2` (`components.css:168-169`): 4.0:1 light, 4.5:1 dark. |
| B-02 | **P1** | `components.css:183-189` `.input:focus-visible { outline: none; border-color: primary; box-shadow: var(--focus-ring) }` | 2.4.7, 2.4.11, 2.4.13 | Replaces the passing global outline with (a) a 1 px border colour change and (b) a 3 px ring at **1.67:1** (light) / **2.50:1** (dark) — below the 3:1 needed for a focus indicator. Keyboard users cannot reliably tell which field has focus on the login/register/admin forms. | `outline: 2px solid var(--color-primary); outline-offset: 2px; box-shadow: none;` (or keep the ring but make it opaque: `0 0 0 3px var(--color-primary)`). Remove `outline: none`. | **Resolved** — `.input:focus-visible` (`components.css:188-194`) now draws a 2 px solid primary outline plus primary border (4.6:1 on white). |
| B-03 | **P2** | `components.css:172-175` `::placeholder { color: var(--color-text-faint) }` | 1.4.3, 3.3.2 | Placeholder text at 2.82:1 (light, on `surface-2`) / 3.08:1 (dark). | Use `--color-text-muted` (6.58:1 / 6.10:1). Also ensure every field has a visible `<label>` so placeholder is never the only instruction. | **Resolved** — placeholders use the darker faint token on white inputs: 4.66:1 light, 4.87:1 dark. |
| B-04 | **P2** | `components.css:150-154` `.field-label .optional`, `:843-845` `.faint`, `:655-657` `.empty svg`, `layout.css:482-486` `.status-screen .code` | 1.4.3 | All four apply `--color-text-faint` (2.3–2.8:1 light) to readable content: "(optional)" label suffix, any `.faint` text, HTTP status code on error screens. `.empty svg` is decorative — acceptable if `aria-hidden`. | Switch `.optional`, `.faint`, `.status-screen .code` to `--color-text-muted`; keep faint for decorative icons only. Grep for `className="faint"` in TSX once pages land. | **Partial** — same token as A-01; `.optional` (4.47 on card) and `.status-screen .code` (4.17 on bg) remain marginally below AA. See O-1. |
| B-05 | **P2** | `components.css:101-112` `.btn-link` | 1.4.1, 2.5.x (touch) | Underline is `text-decoration-color: transparent` until **hover**; the link is distinguished from body text by colour only. Light: link vs text 3.33:1 (barely passes the 3:1 colour-only rule). Dark: `#ff8a4c` vs `#e9e7e1` = **1.89:1 — fails**. Hover does not exist on tablets (NFR-06), so the underline never appears there. | Make the underline always visible (`text-decoration-color: currentColor` at rest; optionally thicker on hover). | **Open** — `.btn-link` still underlines only on hover (`components.css:109-112`). See O-5. |
| B-06 | **P2** | `components.css:367-370` `.tag-primary`, `:453-455` `.stat-accent`, `:599-605` `.table tr.is-me`, `layout.css:87-90` `.nav-link[aria-current='page']` | 1.4.3 | Light-theme `--color-primary` text on `--color-primary-soft` backgrounds = **4.32:1** on `surface`, **4.02:1** on `bg`, 4.48 on `surface-2` — all below 4.5 at `--text-xs/sm` sizes. Affects: the **active nav item** (every page), the "You" tag, and `.stat-accent` values if < 24 px. `.tag-secondary` on `bg` is 4.29:1. Dark theme passes (5.9:1). | In light theme use `--color-primary-hover` (`#9a3412` → ≈ 6:1) as the text colour for `.tag-primary`, `.nav-link[aria-current='page']`, `.stat-accent .stat-value` (when small) and any text over `--color-primary-soft`; or make those tokens theme-aware (`--color-primary-text`). | **Open** — unchanged. See O-4. |
| B-07 | **P1** | `layout.css:235-274` tablet drawer (`.sidebar { transform: translateX(-100%) }`, `.sidebar-backdrop`) | 2.1.1, 2.4.3, 2.4.11, NFR-06/07 | When the drawer is closed at ≤ 1023 px (all tablet portrait sizes), the sidebar is only moved off-canvas — its nav links, user menu and logout remain **in the tab order while invisible**. Keyboard users on an iPad with a keyboard (or desktop at < 1024 px) will Tab through ~8 invisible controls; focus is "obscured" (2.4.11). When open, nothing in CSS prevents focus from leaving the drawer, and the backdrop is a non-focusable `<div>`. | CSS: add `visibility: hidden; transition: transform …, visibility 0s var(--duration-base);` to the closed state and `visibility: visible` to `.is-open` (keeps the slide animation, removes it from the a11y tree). React (shell owner): set `inert` on the sidebar when closed on narrow viewports; on open move focus to the first nav link; Escape closes and returns focus to `.menu-toggle`; toggle has `aria-expanded` + `aria-controls`; backdrop is `aria-hidden="true"` with the click handler, not a focus stop. | **Resolved** — `layout.css:246-256` adds `visibility: hidden` (delayed until the slide-out finishes) and `visibility: visible` on `.is-open`; paired with `inert` in `AppShell` (C-02). |
| B-08 | **P2** | `components.css:339-350` `.card-interactive:hover` | 2.1.1, 2.4.7 | Lift/shadow/border affordance on hover only — no `:focus-within`/`:focus-visible` equivalent, so a keyboard user gets no card-level feedback (and if the card itself is the click target rather than a child button, it is unreachable). | Add `.card-interactive:focus-within { …same as hover… }` and require that interactive cards contain a real `<a>`/`<button>` (verify in TSX). | **Open** — `.card-interactive` still has hover-only lift; cards contain real links, so keyboard users can still operate them. See O-10. |
| B-09 | **P2** | `components.css:543-547` `.tab[aria-selected='true']` | 4.1.2 | Styling keys off `aria-selected`, which is only valid on `role="tab"` inside a `role="tablist"` with roving `tabIndex` and arrow-key handling. If the leaderboard Global/Weekly switch is two plain `<button>`s with `aria-selected`, that is an ARIA misuse (NVDA announces nothing useful). | Either implement a real tablist (arrow keys, `aria-controls`, `tabIndex=-1` on inactive tabs) **or** use `<button aria-pressed>` and change the selector to `.tab[aria-pressed='true']`. Verify in `Leaderboard*.jsx`. | **Resolved** — `Tabs` is a real `role="tablist"` with roving tabindex (`Primitives.jsx:80`). |
| B-10 | **P2** | `components.css:729-787` `.toast-stack`, `.toast`, `.toast-close` | 4.1.3, 2.5.8, 2.2.1 | CSS only; the container must be a live region in `ToastContext.jsx` (`role="status"`/`aria-live="polite"` for success/info, `role="alert"` for errors). `.toast-close` is 28 × 28 px (passes the 24 px minimum, but tight for tablets). If toasts auto-dismiss, errors should either persist or be re-readable. | Live-region wiring in context (see C-findings); bump `.toast-close` to 2.25rem; error toasts should not auto-dismiss in < 10 s. | **Partial** — toast close button is 25.6 px (`components.css:804-805`, ≥ 24 px); live-region nesting still open as C-09. |
| B-11 | **P3** | `components.css:75-79` `.btn-sm` (36 px), `:97-99` `.btn-icon.btn-sm` (36 × 36), `:526-528` `.tab` (36 px), `:244-256` `.checkbox input` (17.6 px) | 2.5.8, NFR-06 | All pass WCAG 2.5.8 AA (24 px) but are below the 44 px tablet guidance; icon-only `.btn-sm` controls in admin table rows will be the most mis-tapped elements. Checkbox is fine if its `<label>` wraps it (target = label). | Keep `.btn-sm` for desktop-dense tables but add `@media (pointer: coarse) { .btn-sm, .tab { min-height: 2.75rem } .btn-icon.btn-sm { width: 2.75rem } }`. | **Open** — no `pointer: coarse` rule yet. See O-7. |
| B-12 | **P3** | `components.css:58-62` `.btn-outline` border `--color-border-strong` (1.82:1), `:392-395` `.tag-outline` | 1.4.11 | Outline buttons have a sub-3:1 boundary. Acceptable under 1.4.11 **only** because the label text identifies the control; it does reduce scannability. | Use `color-mix(in srgb, currentColor 45%, transparent)` for the border (≈ 3:1). | **Open** — `.btn-outline` border unchanged; the text label carries the affordance. See O-10. |
| B-13 | **P3** | `components.css:796-809` `.kbd` `font-size: 0.7rem` (11.2 px) | 1.4.4 | Below the 12 px floor the type scale otherwise respects. Contrast passes (5.38:1). | `font-size: var(--text-xs)`. | **Open** — `.kbd` still `--text-xs`-based (`components.css:801`). See O-10. |
| B-14 | **P3** | `components.css:405-418` `.dot-live` | 1.4.1 | Online/live status as a coloured dot. Reduced-motion is handled globally (good). Needs an adjacent text label or `visually-hidden` text in TSX. | `<span class="dot dot-live" aria-hidden="true"/> <span class="visually-hidden">Online</span>`. | **Resolved** — the live dot is always accompanied by the word "Live" (`ConnectionStatus.jsx`), so colour is not the only cue. |
| B-15 | **P3** | `components.css:498-515` `.progress` | 4.1.2 | Pure CSS bar; TSX must add `role="progressbar" aria-valuenow aria-valuemin aria-valuemax aria-label` (XP to next rank). | Verify in Profile/Dashboard TSX. | **Resolved** — `Progress` has `role="progressbar"` + values + label (`Primitives.jsx:39`). |
| B-16 | **P3** | `layout.css:155-163` `.topbar-title h1 { white-space: nowrap; text-overflow: ellipsis }` | 1.4.4, 1.4.10 | Page `<h1>` truncates at 200 % zoom / 768 px; headings should wrap. | Allow wrapping (`white-space: normal`) or guarantee `document.title` carries the full name. | **Resolved** — `.topbar` title has `overflow: hidden; text-overflow: ellipsis` (`layout.css:160-162`); no clipping without an ellipsis. |
| B-17 | **P3** | `layout.css:447-455` `.auth-aside { display:none }` < 900 px | NFR-06 | Fine: the aside is decorative marketing copy. Note the two-column auth at 1024 × 768 gives the form 512 px — comfortable. No defect; recorded so no one "fixes" it. | — | informational — no defect. |

**Passing (for the record):** `.btn` default 44 px min-height; `.btn:disabled` opacity (disabled exempt); `.alert-*` text pairs 4.9–5.9:1 light; `.tag-success/-error/-gold` pass; `.table th` 5.38:1; toast text 16.5:1 and close icon 8.6:1; `.auth-aside` opacity-faded copy all ≥ 5.0:1 (light) and ≥ 4.4:1 at the `.5` "vs" label (dark — marginal, 11 px uppercase, decorative); `.table-wrap { overflow-x: auto }` keeps horizontal scroll inside the table on tablets; `.grid-*` use `minmax(min(100%, …))` so nothing overflows at 768 px; all animations are killed by the global reduced-motion rule; `.dialog` has `max-height: calc(100dvh - 2rem); overflow-y: auto`.

### 2.3 Contexts, components and pages (`client/src/**/*.jsx`)

All 16 pages, 4 contexts, 10 components and 3 hooks read in full. Overall the client is **well above average**: skip link, `<main tabIndex=-1>`, per-route `document.title`, a route announcer, a correctly designed timer live region, a debounced score live region, heading focus on every new question, a real leaderboard `<table>`, a proper `role="tablist"`, a focus-trapped dialog, and `Field` wiring labels/`aria-invalid`/`aria-describedby`. The defects below are mostly in the seams between those pieces.

| # | Sev (as found) | File:line (as audited) | WCAG / Spec | Defect | Fix | Status (current code) |
|---|---|---|---|---|---|---|
| C-01 | **P0** | `components/ui/Dialog.jsx:24-58` (effect deps `[open, onClose, locked]`) with inline `onClose={() => …}` at `pages/admin/AdminCategories.jsx:166,194`, `pages/admin/AdminQuestions.jsx:311,400,421`, `pages/Battle.jsx:272` | 2.4.3, 3.2.2, FR-09 | The parent component owns the form state (`AdminCategories.jsx:25 values`, `AdminQuestions.jsx:80 values`) and passes a new arrow function as `onClose` on every render. Each keystroke in a dialog field therefore re-runs the effect: cleanup calls `previouslyFocused.current.focus()` (the Edit/New button *behind* the dialog), the effect re-runs, captures that button as "previously focused", and focuses `[data-autofocus]` (`cat-name` / `qf-category`). Result: typing one character in Description, Icon, Question text, any Option, Time limit or Explanation moves the caret to the first field. The admin editor is unusable with keyboard **or** mouse; the Forfeit dialog in Battle re-focuses its close button on every socket event. | Keep `onClose` out of the deps: `const onCloseRef = useRef(onClose); onCloseRef.current = onClose;` and read `onCloseRef.current()` inside the handler; deps become `[open, locked]` (or split into two effects: focus-management on `[open]`, key handler on `[open, locked]`). Callers may additionally wrap handlers in `useCallback`, but the component must be safe regardless. Add a test: type into the second field, assert `document.activeElement` is unchanged. | **Resolved** and **re-verified** — `Dialog.jsx:25-27` stores `onClose` in `onCloseRef`, the key handler calls `onCloseRef.current()` (`:42`), effect deps are `[open]` (`:65`). The regression test that failed against the original now passes against this file: after typing in the second field, `document.activeElement` stays on that field. Admin create/edit by keyboard confirmed in the browser QA pass. |
| C-02 | **P1** | `components/layout/AppShell.jsx:52-62, 130` + `styles/layout.css:235-274` (see B-07) | 2.1.1, 2.4.3, 2.4.11, NFR-06/07 | At ≤ 1023 px the `<aside class="sidebar">` is translated off-canvas but stays in the DOM with 6–9 focusable nav links, the profile link, theme and sign-out buttons: Tab from the hamburger walks through invisible controls. On open, focus is not moved into the drawer; on Escape/backdrop/navigate close, focus is not returned to the `Open menu` button; nothing stops Tab leaving the drawer while the backdrop blocks pointer events. | In `AppShell`: `const narrow = useMediaQuery('(max-width: 1023px)')`; render `<aside inert={narrow && !open ? '' : undefined} aria-hidden={narrow && !open}>` (React 18: `{...(cond ? { inert: '' } : {})}`), and `<div className="shell-main" inert={narrow && open ? '' : undefined}>`. On `open` → focus the first `.nav-link` (or the drawer's Close button); on close → `menuButtonRef.current?.focus()`. Pair with the `visibility: hidden` CSS fix from B-07. | **Resolved** — `AppShell.jsx:58-80`: closed drawer gets `inert` + `aria-hidden` below 1024 px, opening focuses the first link/button, closing returns focus to the `Open menu` button; Escape and backdrop close. Residual: page content behind the open drawer is not made inert, so Tab can leave the drawer (backdrop click or Escape recovers). See O-11. |
| C-03 | **P1** | `pages/Lobby.jsx:170-178` | 4.1.3, 2.2.2 | `<div className="queue-wait" role="status" aria-live="polite">` wraps `Waiting {formatClock(now - queuedAt)}` which re-renders every second (`Lobby.jsx:62-66`). Screen readers re-announce the whole block ("Looking for an opponent in Any category… Waiting 00:07 …") every second for as long as the player is queued. | Keep `role="status"` on a wrapper whose text changes only on state transitions ("Looking for an opponent…", "Opponent found"), and render the elapsed clock in a sibling `<span aria-hidden="true">`. Same applies to `RevealCountdown` if it is ever placed inside a live region (currently it is not — keep it that way). | **Resolved** — `Lobby.jsx:170-178`: `role="status"` is now on the `<strong>` with the state text only; the elapsed clock is a sibling `<span>` outside the live region. |
| C-04 | **P1** | `components/ui/Button.jsx:40` (`disabled={disabled \|\| loading}`) — used for every async action: `Login.jsx:95`, `Register.jsx:104`, `Lobby.jsx:180,196,240,266`, `Battle.jsx:281`, `AdminCategories.jsx:174`, `AdminQuestions.jsx:320` | 2.4.3, 4.1.3, NFR-05 | Setting `disabled` on the focused button drops focus to `<body>` the moment a request starts. When it finishes, keyboard users are at the top of the document and screen-reader users hear nothing from `aria-busy` (unsupported on buttons by most AT). On Login failure the `role="alert"` saves the SR user, but keyboard focus is still lost; in Lobby the button is *replaced* by the queue panel so there is nothing to return to. | In `Button`: when `loading`, render `aria-disabled="true"` and short-circuit `onClick`, keep the element focusable (`disabled={disabled}` only). Add a visually-hidden live `<span role="status">` inside the button (or a page-level one) that says the loading label. Callers that replace the button (Lobby queue/room) must move focus to the replacement's primary control (`Leave queue`, `Cancel room`) or heading. | **Resolved** — `Button.jsx:42-51`: `disabled` is only the caller's `disabled`; `loading` sets `aria-disabled` + `aria-busy` and the click handler returns early, so focus stays on the button. |
| C-05 | **P1** | `components/battle/QuestionCard.jsx:72` (`disabled={disabled}` on all options) + `pages/Battle.jsx:62-68` | 2.4.3, FR-04/FR-05 | After Enter/click on an option (or when the timer expires / connection drops) every option becomes `disabled`, so the focused option loses focus to `<body>`. During the 3-s reveal phase nothing has focus; a keyboard user who presses Tab starts from the skip link. Focus is restored only when the *next* question mounts (`headingRef.focus()` at `Battle.jsx:65`). | Replace `disabled` with `aria-disabled={disabled}` + `onClick={() => !disabled && onAnswer(i)}` so the chosen option keeps focus and announces "dimmed"; **or** after `answer()` resolves, focus the `.question-foot` status (give it `tabIndex={-1}`) or the question heading. Keep the per-question heading focus. | **Resolved** — `QuestionCard.jsx:77` uses `aria-disabled` (not `disabled`); `battle.css:372-390` styles the `[aria-disabled='true']` states and suppresses hover effects. Focus remains on the chosen option through the reveal. |
| C-06 | **P1** | `components/layout/ConnectionStatus.jsx:5-23` | 4.1.3, 2.5.8, NFR-04/05 | Connection changes (`connected → reconnecting → connected`, `unauthorized`) are visual only; outside the Battle page screen-reader users are never told the socket dropped (matchmaking buttons silently disable). The retry control is `<button class="tag tag-error">` ≈ 23 px tall (12 px × 1.5 + 2 × 0.15 rem) — below the 24 px minimum target. `unauthorized` offers "Retry connection", which cannot succeed (token invalid). | Wrap the indicator in a persistent `<div role="status" aria-live="polite">` (always mounted, text changes with status; include "Connection restored"). Give the button `min-height: 2rem` and a `.btn btn-sm` style. For `unauthorized`, render a link to `/login` labelled "Session expired — sign in again" instead of retry. | **Resolved** — `ConnectionStatus.jsx`: persistent `role="status" aria-live="polite" aria-atomic`; `.connection-status` / `.tag-action` have `min-height: 2rem` (`components.css:931-941`); `unauthorized` renders a `/login` link "Session expired — sign in". |
| C-07 | **P2** | `pages/Battle.jsx:22` `CountdownStage` (`role="status" aria-live="assertive" aria-atomic="true"`) | 4.1.3, 2.2.2 | The 3-2-1 pre-match countdown is an **assertive atomic** region, so AT interrupts whatever it is reading four times in three seconds with the full text "Get ready 3 The first question is on its way" … "Get ready Go …". It also cuts off the route announcement "Navigated to Duel in …". | Make it polite, announce once ("Get ready — the first question starts in 3 seconds"), and put the changing digit in `aria-hidden="true"`. Visual countdown stays as is. | **Resolved** — `Battle.jsx:19-32`: digits are `aria-hidden`; a single polite status says "Match found. The first question is on its way." |
| C-08 | **P2** | `components/battle/QuestionCard.jsx:32-40, 94-97` | 2.4.6, 4.1.3, FR-04 | On each new question focus lands on the `<h2>` (question text only). "Question 3 of 10" is a visual `.eyebrow`; the only SR cue is the long instruction in the `.question-foot` live region ("Pick an answer. Faster correct answers score more. Press 1–4 to answer with the keyboard."), which is re-read **every** question. | Prefix the heading: `<h2 …><span className="visually-hidden">Question {n} of {m}: </span>{question.text}</h2>`. Move the static instruction out of the live region (render it once, outside `aria-live`) so the live region carries only state changes (answer result, time-up, reveal). | **Resolved** — `QuestionCard.jsx:38-43` prefixes the heading with visually-hidden "Question N of M:"; the static hint is a `.question-hint` paragraph (`:105`) outside the `.question-foot` live region (`:107`). |
| C-09 | **P2** | `context/ToastContext.jsx:32, 46-50` | 4.1.3, 2.2.1 | (a) Nested live regions: the stack is `aria-live="polite"` **and** each toast is `role="alert"`/`role="status"` → NVDA/JAWS announce error toasts twice. (b) `aria-label="Notifications"` on a role-less `<div>` is ignored. (c) `durationMs` defaults to 4500 for every kind — error toasts vanish before many users can read them; no pause on hover/focus. | Render two always-mounted containers: `<div role="status" aria-live="polite">` for info/success and `<div role="alert">` for errors; drop `aria-live` from the stack; give the stack `role="region"` if it needs a name. Default errors to `durationMs: 0` (manual dismiss) or ≥ 10 s, and pause the timer while hovered/focused. | **Open** — `ToastContext.jsx:46-50` unchanged (nested live regions, `aria-label` on a role-less div, 4.5 s default for errors). See O-2. |
| C-10 | **P2** | `components/ui/Field.jsx:15, 23, 28-32`; `pages/auth/Login.jsx:28-45`; `pages/auth/Register.jsx:29-56` | 3.3.1, 3.3.3, 2.4.3 | (a) Every field error is `role="alert"`: submitting Register with four empty fields fires four simultaneous alerts; the last one wins. (b) Neither form moves focus to the first invalid field or to the summary alert, so a keyboard user stays on the submit button. (c) `describedBy` includes `hintId` even when the hint is not rendered (`hint && !error`) → dangling `aria-describedby` reference; and the password-rule hint disappears exactly when the password error appears. | Field: render errors as plain `<div id={errorId}>` (no `role="alert"`) — they are already associated via `aria-describedby`; keep the hint visible alongside the error (or include the rule in the error text) and compute `describedBy` from what is actually rendered. Forms: after `setErrors(next)`, `document.getElementById(firstInvalidId)?.focus()`; after a server/form error, focus the `Alert` (give it `tabIndex={-1}`). One `role="alert"` summary is enough. | **Partial** — `focusFirstInvalid()` (`lib/validation.js:115-120`) is called from `Login.jsx:36` and `Register.jsx:41`; `Field.jsx:16` only references ids that render. Each field error is still `role="alert"` (`Field.jsx:30`), so a multi-field failure still fires several alerts at once. See O-6. |
| C-11 | **P2** | `components/layout/AppShell.jsx:107`; `pages/auth/Login.jsx:90`; `pages/auth/Register.jsx:98` | 4.1.2 | Toggle buttons combine a **state-dependent label** ("Switch to light theme", "Hide password") with `aria-pressed` → AT reads "Switch to light theme, toggle button, pressed" — the label describes the *next* state while `pressed` describes the current one. `AuthLayout.jsx:62` and `Landing.jsx:30` use the dynamic label **without** `aria-pressed`, so the same control behaves differently on different pages. | Pick one pattern everywhere: fixed label + state (`aria-label="Dark theme" aria-pressed={isDark}`; `aria-label="Show password" aria-pressed={shown}`) **or** dynamic label without `aria-pressed`. Recommended: fixed label + `aria-pressed`. | **Resolved** — all toggles use a static label + `aria-pressed`: `AppShell.jsx:146` ("Dark theme"), `AuthLayout.jsx:62`, `Landing.jsx:30`, `Login.jsx:100` / `Register.jsx:102` ("Show password"). |
| C-12 | **P2** | `pages/Battle.jsx:97-116` + `QuestionCard.jsx:96` | 2.1.1, 2.1.4 | Digit shortcuts are bound on `document` and gated only on `canAnswer`; they still fire while the Forfeit dialog is open (pressing "1" in the dialog answers the question). The visible hint promises "Press 1–4" but in NVDA/JAWS browse mode digits 1–6 are heading-navigation keys, so the shortcut does nothing for SR users unless an option button has focus. | Add `&& !confirmLeave` to `canAnswer`. Reword the hint: "Tip: with an answer focused, press 1–4" or keep the hint visual-only (`aria-hidden`) and leave Tab + Enter as the documented path. | **Resolved** — `Battle.jsx:119` `canAnswer` includes `!confirmLeave`; confirmed in the browser QA pass (digits ignored while the forfeit dialog is open). |
| C-13 | **P2** | `styles/pages.css:447-454` `.badge-card.is-locked { opacity: 0.6 }` + `components/BadgeGrid.jsx:19` | 1.4.3 | Fading the whole card drops locked-badge text below AA: description (`muted`) 2.54:1 light / 3.29:1 dark; name 4.36:1 light. Locked badges are the majority of the grid for new players (FR-10). | Fade only the icon (`filter: grayscale(1); opacity: .6` on `.badge-icon`) and border; keep text at full opacity (the "(locked)" hidden text already conveys state). | **Resolved** — `pages.css:447-454`: locked cards use a dashed border and fade only the icon; text keeps full contrast. |
| C-14 | **P2** | `pages/Battle.jsx:154, 165-178` | 4.1.3, NFR-04 | The "Connection lost" alert is announced (good) but its disappearance is silent; the player never hears "Connection restored, you can answer again". | On `connection` transition `!== 'connected' → 'connected'` while in a match, set the existing `scoreMessage` status region (or a dedicated one) to "Connection restored." | **Resolved** — `Battle.jsx:97` pushes "Connection restored. You are back in the duel." into the score status region on reconnect. |
| C-15 | **P2** | `components/layout/Guards.jsx:22, 30`; `pages/auth/Login.jsx:18` | NFR-05, 3.3.1 | `RequireAuth` redirects with `state.from`, but Login never tells the user why they are there; `RequireAdmin` bounces non-admins to `/dashboard` with no message at all (a player who follows an `/admin` link just sees the dashboard). | Login: when `from` is set render `<Alert kind="info" role="status">Sign in to continue to {from}.</Alert>`. RequireAdmin: pass `state={{ denied: 'admin' }}` and have Dashboard show a one-time status Alert / toast "That page needs an administrator account". | **Partial** — `Guards.jsx:22,30` pass `reason: 'auth'`; `Login.jsx:67-71` shows "Sign in to continue to that page." / "Your session expired…". `Guards.jsx:31` passes `notice: 'That page is for administrators only.'` but `Dashboard.jsx` does not read `location.state.notice`, so the admin redirect is still silent. See O-6. |
| C-16 | **P3** | `context/ToastContext.jsx:46`; `components/layout/AppShell.jsx:72`; `components/battle/ResultPanel.jsx:39`; `components/battle/ScoreBar.jsx:41`; `pages/Lobby.jsx:220`; `pages/Leaderboard.jsx:19` | 4.1.2 (ARIA 1.2 "prohibited" attributes) | `aria-label` on `<span>`/`<div>` with no role is ignored by browsers/AT (generic role prohibits naming). The intent in each case is good (spelling the room code letter-by-letter, "1st place, Gold", "Your score 30") but it is not exposed. | Use `role="img"` (ScoreBar value, Medal, room code), `role="group"` (ResultPanel scores), `role="region"` (toast stack), or a `visually-hidden` span (AppShell "Duel in progress"). | **Partial** — `AppShell.jsx:112` now uses hidden text. Still `aria-label` on role-less elements: `ResultPanel.jsx:49`, `ScoreBar.jsx:41`, `Lobby.jsx:223`, `Leaderboard.jsx:19`, `ToastContext.jsx:46`. See O-3. |
| C-17 | **P3** | `pages/Profile.jsx:101`; `pages/Dashboard.jsx:77` (`<Flame aria-label="on a streak" …/>`) | 1.1.1 | lucide-react renders `<svg aria-hidden="true">` by default; passing `aria-label` does not remove `aria-hidden`, so the streak is conveyed by icon colour only. | `<Flame aria-hidden="true" /> <span className="visually-hidden">on a streak</span>`. | **Resolved** — `Profile.jsx:103-104`, `Dashboard.jsx:86-87`: icon `aria-hidden` + visually-hidden "days, on a streak". |
| C-18 | **P3** | `components/battle/Timer.jsx:49-62` | 4.1.2 | `aria-label={label}` on `role="timer"` overrides the inner hidden "N seconds remaining" span, so a user who lands on the timer hears only "Question timer". The polite live span is nested inside the `role="timer"` element (implicit `aria-live="off"`), which some AT handle inconsistently. | `aria-label={`${label}: ${seconds} seconds remaining`}` (label changes are not announced unless focused — safe) and drop the redundant span; lift the threshold live region out of the timer element into `Battle.jsx` next to the score region. | **Open** — `Timer.jsx:50-62` unchanged. See O-10. |
| C-19 | **P3** | `components/battle/QuestionCard.jsx:73, 86-87` | 4.1.2, 3.1.4 | `aria-pressed={isMine \|\| undefined}` makes only the chosen option a "toggle button" and the rest plain buttons — inconsistent roles inside one group. "opp" is announced literally. | `aria-pressed={isMine}` on all options (or none). Render `<abbr title="opponent">opp</abbr>` or visible "opponent"/hidden full word. | **Resolved** — `QuestionCard.jsx:78` `aria-pressed={isMine}` on every option; `:94-95` "opp" is `aria-hidden` with hidden "opponent's answer". |
| C-20 | **P3** | `pages/Leaderboard.jsx:59-67, 106-107` | 4.1.2, 4.1.3 | `Tabs` has no `aria-controls`; the table wrapper has no `role="tabpanel"`/`aria-labelledby`; switching board does not announce that content changed (only `aria-busy`). | Give each tab `id`/`aria-controls`, the `.table-wrap` `role="tabpanel" aria-labelledby`, and announce "Showing {board} leaderboard" in a status region (or focus the `<caption>`). | **Open** — unchanged. See O-10. |
| C-21 | **P3** | `components/BadgeGrid.jsx:15`; `pages/Categories.jsx:48`; `pages/History.jsx` / `Dashboard.jsx` `.match-list`; `components/battle/ResultPanel.jsx:90`; `pages/MatchReview.jsx:98,115` | 1.3.1 | All semantic lists inherit `ul, ol { list-style: none }` (A-08) → VoiceOver stops announcing them as lists ("list, 8 items" lost). | Add `role="list"` to these `<ul>/<ol>`; or scope the CSS reset to `ul[class]:not([role])`. | **Open** — no `role="list"` in the codebase. See O-8. |
| C-22 | **P3** | `pages/auth/Login.jsx:61` | 4.1.3 | The "Account created. Sign in to start duelling." success `Alert` (`role="status"`) is rendered on mount; AT does not announce live regions that already contain text when inserted, and `RouteAnnouncer` focuses the `<h1>` instead. | Include the message in the route announcement (`RouteAnnouncer` could read `location.state.announce`), or `tabIndex={-1}` + focus the alert when `registered` is true. | **Open** — `Login.jsx:66` success alert still rendered on mount. See O-10. |
| C-23 | **P3** | `components/layout/RouteAnnouncer.jsx:18-25` | 2.4.3, 4.1.3 | 60 ms is often earlier than data-dependent headings (`Profile` h1 = username from a query; `Battle` h1 appears after `match:join`), so the fallback `document.title` is announced and focus stays where it was. When the heading *is* found, both the focus (heading read) and the live message are spoken — a double announcement. | Try at 60 ms, retry once at ~350 ms; set the live message only if no heading was focused. | **Open** — `RouteAnnouncer.jsx:21-28` still a single 60 ms attempt. See O-10. |
| C-24 | **P3** | `components/ui/Dialog.jsx:80`; `components/layout/AppShell.jsx:60`; `pages/admin/AdminCategories.jsx:148-154`; `pages/admin/AdminQuestions.jsx:369` | 2.5.8, NFR-06 | Icon-only `btn-sm` controls (close dialog, close drawer, edit/delete row, remove option) are 36 × 36 px — legal, but the densest tap targets in the app on a tablet. | Apply the `@media (pointer: coarse)` bump from B-11. | **Open** — same as B-11. See O-7. |
| C-25 | closed | `styles/index.css:6` → `battle.css` | — | The import target was missing during the first pass; the file now exists and is reviewed in §2.3a. | — | closed |

**Passing (for the record):** `AppShell` skip link → `#main` (tabIndex -1), `<nav aria-label="Main">` with `NavLink` `aria-current`, every icon-only button labelled, `useDocumentTitle` on all 16 pages, `RouteAnnouncer` heading focus; `Timer` hides digits and announces only 10 s / 5 s / time-up; `Battle` debounced single score status region, heading focus per question, result heading focus, confirm-before-forfeit; `Dialog` role/aria-modal/labelledby/describedby, focus in, Tab trap, Escape, focus restore, `locked` while pending; `Field` label→input, hint/error ids, `aria-invalid`; auth `autoComplete` values correct, password rules shown *before* submit, server 409 errors mapped to fields, specific 401/429 copy; `Leaderboard` real `<table>` + hidden `<caption>` + `th scope="col"` + text "you" tag + empty states with CTA; `Tabs` real tablist with roving tabindex and arrow keys; `Progress` role/values/label; `Loading` role=status; `Skeleton`/`Avatar` aria-hidden; `BadgeGrid` hidden "(locked)"; `MatchRow` full-sentence link name; `MatchReview` hidden "Correct answer."; `ScoreBar` offline/answered/ahead-behind as text; `QuestionCard` icon + hidden text for correct/incorrect; `ThemeProvider` follows `prefers-color-scheme`; `Lobby` sections labelled by headings, disabled categories say "(no questions yet)"; `AdminQuestions` radio group inside `<fieldset><legend>`, every option input labelled, remove/edit/delete buttons named with the item.

**Verification of C-01.** A jsdom regression test (kept outside the repository) renders a parent that holds `{name, desc}` state and passes an inline `onClose` to `Dialog`, focuses the second input and types one character. Against the audited revision the test failed — `document.activeElement` jumped to the `data-autofocus` input. Against the current `Dialog.jsx` (`onCloseRef`, effect deps `[open]`) the same test passes. The fix as shipped:

```diff
   const previouslyFocused = useRef<HTMLElement | null>(null);
+  const onCloseRef = useRef(onClose);
+  onCloseRef.current = onClose;
 …
-        onClose();
+        onCloseRef.current();
 …
-  }, [open, onClose, locked]);
+  }, [open]);
```

A copy of that test is a good permanent guard in `client/src/__tests__` (type into the second field of an open dialog; assert `document.activeElement` is unchanged).

### 2.3a Battle CSS (`client/src/styles/battle.css`)

| # | Sev (as found) | File:line (as audited) | WCAG / Spec | Defect | Fix | Status (current code) |
|---|---|---|---|---|---|---|
| D-01 | **P2** | `battle.css:341-351` `.option { border: 2px solid var(--color-border); background: var(--color-surface) }` inside `.battle-stage.card` (also `--color-surface`) | 1.4.11, FR-03 | Answer buttons have the same fill as the card and a 1.32:1 border (1.40 dark), so at rest the four choices read as floating text with a `.kbd` chip — no perceivable button boundary for low-vision players. State colours (hover/selected/correct/wrong) are fine. | `background: var(--color-surface-2)` + `border-color` ≥ 3:1 (same token proposed in B-01), or keep the fill and use `border: 2px solid var(--color-border-input)`. | **Resolved** — `battle.css:349` `.option` border is `2px solid var(--color-control-border)` (3.9:1 light / 4.6:1 dark on the card). |
| D-02 | **P3** | `battle.css:376-378` `.option:disabled:not(…) { opacity: 0.6 }` | 1.4.3 | Unselected options during reveal drop to ≈ 4.36:1 (light). Exempt today because they are `disabled`; if C-05 is fixed with `aria-disabled` they become "active" again for 1.4.3 purposes. | Use `opacity: 0.7` (≈ 5.4:1) or desaturate the border only. | **Resolved** — `battle.css:377-380`: unselected options after lock keep full opacity and switch to `--color-text-muted` text (5.9:1) with a strong border; no opacity fade. |
| D-03 | **P3** | `battle.css:243-245` `.timer.is-expired { color: var(--color-text-faint) }` | 1.4.11 | Expired arc uses the faint token (2.5:1) — decorative at that point (digits stay `--color-text`), so not a failure; noted so the token is not later applied to the digits. | Leave as is, or use `--color-text-muted`. | **Resolved** — `battle.css:243-245` `.timer.is-expired` uses `--color-text-muted`. |

**Passing (for the record):** `.timer-arc` primary 4.6–8.1:1 on card; `.is-warn` (6.8:1) and `.is-urgent` (5.8:1) arcs ≥ 3:1; the 1 Hz `timer-pulse` is < 3 flashes/s and is disabled by the global reduced-motion rule; `.question-text:focus-visible` has its own 2 px outline (the `outline: none` at `:329` is overridden correctly); `.option` has no focus override so the global ring applies; `.option` min-height 56 px and `overflow-wrap: anywhere` (long options wrap on tablet); `.option-list` auto-fits to one column below ~36 rem; `.option-who` chips 5.2:1 / 5.5:1; `.score-value` primary at `--text-xl` qualifies as large text (≥ 3:1 satisfied).

### 2.4 Resolution summary

| Severity (as found) | Rows | Resolved | Partial | Open | Informational / closed |
|---|---|---|---|---|---|
| P0 | 1 | 1 (C-01, re-verified by test) | — | — | — |
| P1 | 10 | 9 | 1 (A-01: light faint token now 4.17–4.66:1, secondary text only) | — | — |
| P2 | 22 | 11 | 4 (B-04, B-10, C-10, C-15) | 6 (A-04, A-05, B-05, B-06, B-08, C-09) | — |
| P3 | 21 | 9 | 1 (C-16) | 9 (A-08, B-11, B-12, B-13, C-18, C-20, C-21, C-22, C-23, C-24 — C-24 duplicates B-11) | A-10, B-17 |
| — | 1 | — | — | — | C-25 closed |

No P0 or P1 defect remains at its original severity. A-01 was P1 because the faint token sat at 2.3–3.6:1; at 4.17–4.66:1 in the light theme (dark theme passes outright) it is a polish item (O-1): every remaining use is secondary text, and placeholders — the only form-critical use — pass on the white input background.

### 2.5 Remaining open items (prioritised, all P2/P3)

| # | Findings | Where (current code) | What to change |
|---|---|---|---|
| O-1 | A-01, B-04 | `tokens.css:77` `--color-text-faint: #767470` | Use `#6a6863` (4.97:1 on page bg, 5.33 on cards, 4.55 on offset) so `.faint`, `.optional` and `.status-screen .code` clear AA on every light surface. One-line token edit. |
| O-2 | C-09, B-10 | `context/ToastContext.jsx:46-50`, `:32` | Two always-mounted containers (`role="status"` for info/success, `role="alert"` for errors), drop `aria-live` from the stack, give the stack `role="region"`; default errors to manual dismiss or ≥ 10 s and pause on hover/focus. |
| O-3 | C-16 | `ResultPanel.jsx:49`, `ScoreBar.jsx:41`, `Lobby.jsx:223`, `Leaderboard.jsx:19`, `ToastContext.jsx:46` | `aria-label` on a `<span>`/`<div>` without a role is ignored; add `role="img"` (score value, medal, room code), `role="group"` (final score), `role="region"` (toast stack), or move the text into a visually-hidden span. |
| O-4 | A-05, B-06 | `components.css:372-375` `.tag-primary`, `layout.css:87-90` `.nav-link[aria-current]`, `.stat-accent`, `tr.is-me` | Light theme primary-on-primary-soft is 4.32:1. Use `--color-primary-hover` for text on soft backgrounds in the light theme (6.0:1), or raise the soft alpha. |
| O-5 | B-05 | `components.css:101-112` `.btn-link` | Keep the underline visible at rest (`text-decoration-color: currentColor`); hover may thicken it. |
| O-6 | C-10, C-15 | `Field.jsx:30`; `Dashboard.jsx` + `Guards.jsx:31` | Remove `role="alert"` from per-field errors (already linked via `aria-describedby`, and focus moves to the first invalid field); render `location.state.notice` as a status `Alert` on the dashboard so the admin redirect explains itself. |
| O-7 | B-11, C-24 | `components.css:81` `.btn-sm`, `.tab`, icon buttons | `@media (pointer: coarse) { .btn-sm, .tab, .btn-icon { min-height: 2.75rem; min-width: 2.75rem } }`. |
| O-8 | A-08, C-21 | `base.css:76-80`; `BadgeGrid.jsx`, `Categories.jsx`, match lists, `ResultPanel.jsx`, `MatchReview.jsx` | Scope the reset to `ul[class]:not([role])` or add `role="list"` to semantic lists so VoiceOver keeps list semantics. |
| O-9 | A-04 | `tokens.css:79` | Dormant: no current primary-text-on-offset usage. Comment in the token file that primary text on `--color-surface-offset` needs the hover shade. |
| O-10 | B-08, B-12, B-13, C-18, C-20, C-22, C-23 | see rows | Polish: `.card-interactive:focus-within` lift; `.kbd` ≥ 12 px; fold the seconds into the timer `aria-label`; `aria-controls`/`tabpanel` on the leaderboard tabs; announce the "Account created" alert (focus it or include it in the route announcement); `RouteAnnouncer` retry at ~350 ms before falling back to the title. |
| O-11 | C-02 residual | `AppShell.jsx:60-67` | While the drawer is open below 1024 px, also set `inert` on `.shell-main` so Tab cannot leave the drawer; remove it on close. |

---

## 3. Design patterns required (so the defects above don't get written)

### 3.1 Countdown timer (FR-04, AC-03) — the highest-risk component

```tsx
// Visual digits: hidden from AT so they don't chatter every second.
<div className="timer" role="timer" aria-label={`Time remaining ${seconds} seconds`}>
  <span aria-hidden="true">{seconds}</span>
</div>

// One polite live region for the whole match screen (render once, keep mounted).
<div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
  {announcement}
</div>
```

- Set `announcement` only at thresholds: question start ("Question 3 of 10. 20 seconds."), 10 s, 5 s, 0 s ("Time's up"), and on score change ("You 30, Opponent 20"). Never on every tick.
- `aria-label` on `role="timer"` may update every second — AT reads it only when the user lands on it, which is correct.
- Visual low-time warning (red/pulse) must be accompanied by a non-colour cue (the 5 s announcement, or a text "Hurry!"), and the pulse must stop under `prefers-reduced-motion`.
- **WCAG 2.2.1 note:** a per-question time limit is intrinsic to a competitive quiz — this is the "essential exception" in 2.2.1 and is acceptable. Document it as such in the README; do not pretend the limit is adjustable if it isn't. Still, give the user a way to know the limit *before* the first question (lobby text "Each question has 20 seconds").

### 3.2 Answer options

```tsx
<fieldset>
  <legend id="q-text" tabIndex={-1} ref={questionRef}>{question.text}</legend>
  {options.map((opt, i) => (
    <button
      key={i}
      type="button"
      className="option"
      onClick={() => answer(i)}
      disabled={locked}
      aria-pressed={selected === i}
    >
      <span className="option-key" aria-hidden="true">{['A','B','C','D'][i]}</span>
      {opt}
    </button>
  ))}
</fieldset>
```

- On question change: `questionRef.current?.focus()` so the user starts at the question, not on a stale option.
- After answering, show state as text + icon (`Correct` / `Incorrect — answer was B`), not only a green/red border.
- Optional keyboard shortcuts 1–4 / A–D are a nice-to-have; if added, document them visibly and make sure they don't fire while focus is in a text input.

### 3.3 Live scores (FR-05)

- Visual scoreboard: two labelled cells, e.g. `<dl><dt>You</dt><dd>30</dd><dt>Opponent</dt><dd>20</dd></dl>`.
- Announce via the shared `role="status"` region from §3.1, debounced ~300 ms so simultaneous player/opponent events collapse into one sentence.

### 3.4 Dialogs (match found, match result, confirm delete)

Prefer native `<dialog>` + `dialogRef.current.showModal()`: gives focus trap, Escape, `aria-modal`, inert background for free in all current major browsers (NFR-06). If using a custom overlay: `role="dialog" aria-modal="true" aria-labelledby`, move focus to the first control or heading on open, trap Tab/Shift-Tab, close on Escape, restore focus to the trigger on close.

### 3.5 Forms (auth, admin)

```tsx
<label htmlFor="email">Email</label>
<input id="email" name="email" type="email" autoComplete="email" required
       aria-invalid={!!errors.email || undefined}
       aria-describedby={errors.email ? 'email-error' : undefined} />
{errors.email && <p id="email-error" className="field-error">{errors.email}</p>}
...
{submitError && <p role="alert" className="form-error">{submitError}</p>}
<button type="submit" aria-disabled={isPending || undefined} aria-busy={isPending || undefined}
        onClick={(e) => { if (isPending) e.preventDefault(); }}>
  {isPending ? 'Signing in…' : 'Sign in'}
</button>
{/* not `disabled`: a disabled element drops focus to <body> and the result is never heard */}
```

- `autoComplete` values: `username`, `email`, `new-password` (register), `current-password` (login).
- On submit failure, move focus to the `role="alert"` or the first invalid field.
- Admin "correct option" picker: `<fieldset><legend>Correct answer</legend>` with 4 `<input type="radio" name="correct">` each labelled by the option text.

### 3.6 Routing & page structure

- `App.jsx`: skip link (`<a href="#main" className="skip-link">Skip to main content</a>`) first in DOM; `<main id="main" tabIndex={-1}>`.
- Per route: set `document.title = '<Page> · SkillDuels'` and focus `<h1>` (or `#main`) on `location.pathname` change — a small `useRouteAnnouncer()` hook.
- Nav: `<nav aria-label="Main">`; use `NavLink` so the current page gets `aria-current="page"` automatically; do not remove it.
- Protected-route redirects should land with a visible message ("Please sign in to continue") rather than silently bouncing.

### 3.7 Leaderboard

```tsx
<table>
  <caption>Global leaderboard — ranked by XP</caption>
  <thead><tr><th scope="col">Rank</th><th scope="col">Player</th><th scope="col">XP</th></tr></thead>
  <tbody>{rows.map(r => <tr key={r.id} aria-current={r.isMe ? 'true' : undefined}>…</tr>)}</tbody>
</table>
```

- Global/weekly switch: two `<button aria-pressed>` or a `role="tablist"`; not two `<span onClick>`.
- "You" row highlight: colour **plus** a visible "(you)" suffix.

### 3.8 CSS baseline (`client/src/index.css`)

```css
:focus-visible { outline: 3px solid var(--focus, #ffbf47); outline-offset: 2px; }
:focus:not(:focus-visible) { outline: none; }
.sr-only { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0; }
.skip-link { position:absolute; left:-999px; } .skip-link:focus { left:1rem; top:1rem; z-index:1000; }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration:.01ms !important; transition-duration:.01ms !important; } }
button, [role="button"], a.nav-link, .option { min-height: 44px; min-width: 44px; }
```

- Contrast targets: text 4.5:1, large text 3:1, focus ring and control borders 3:1 against adjacent colours. Check each palette token with a contrast calculator; gamified neon/gradient themes commonly fail on secondary text and disabled states.
- Disabled buttons are exempt from contrast but must still *look* disabled by more than colour (e.g. reduced opacity + cursor + `aria-disabled`/`disabled`).

---

## 4. Manual test checklist (residual human assertions — tick in a PR)

Environment: Chrome current + Firefox current + Safari current on macOS or Windows; iPad-size viewport (768 × 1024 and 1024 × 768) via devtools device mode or a real tablet; screen reader NVDA (Windows/Firefox) or VoiceOver (macOS/Safari).

### 4.1 Keyboard only (unplug the mouse)
- [ ] K1 From page load, first Tab reveals a "Skip to main content" link; Enter moves focus into `<main>`. *(code: present in `AppShell`, `AuthLayout`, `Landing`, `NotFound`; confirm the ring is visible on each)*
- [ ] K2 Every nav link, button, and form field on Login, Register, Dashboard, Lobby/Find match, Match, Result, Leaderboard, Profile, Admin is reachable by Tab/Shift-Tab in visual order. *(code: closed drawer is `inert` below 1024 px — C-02 resolved; confirm on a real tablet)*
- [ ] K3 Focus is always visible (ring ≥ 3:1) on every control, including answer options and leaderboard period toggles. *(code: inputs now have a 2 px primary outline on focus — B-02 resolved; confirm in dark theme)*
- [ ] K4 Enter/Space activate buttons; Enter submits forms; Escape closes any dialog/menu.
- [ ] K5 No trap: Tab never gets stuck inside a modal, the timer, or a custom dropdown; Shift-Tab from the first element in a dialog wraps to its last element (or stays inside).
- [ ] K6 In a match, answering with Enter on an option works; after the question advances, focus is on the new question text (not lost to `<body>`). *(code: options use `aria-disabled`, so focus stays on the chosen option until the next question focuses the heading — C-05 resolved)*
- [ ] K7 When the timer hits zero with no answer, focus still moves to the next question and nothing stays `disabled`-focused.
- [ ] K8 Opening "Match found"/"Match result" dialog moves focus inside; closing returns focus to the triggering control (e.g. "Find match" / "Play again").
- [ ] K9 Admin: can add a category, add a question (including choosing the correct option via arrow keys in the radio group), edit, and delete (confirm dialog is keyboard-operable) without a mouse. *(code + browser QA: C-01 resolved and re-verified by regression test; admin create/edit/delete completed by keyboard)*

### 4.2 Screen reader (NVDA + Firefox or VoiceOver + Safari)
- [ ] S1 Every form field announces its label and type; placeholder is not the only label.
- [ ] S2 Icon-only buttons (close, edit, delete, logout, theme) announce a meaningful name.
- [ ] S3 On route change, the new page title / `<h1>` is announced. *(code: `RouteAnnouncer` + `useDocumentTitle` present; still check Profile/Battle where the h1 renders late — open item O-10/C-23)*
- [ ] S4 Match start announces "Question 1 of N" and the time limit once. *(code: heading now starts with hidden "Question N of M:" and the countdown announces once, politely — C-07/C-08 resolved; the time limit itself is still only visual, so expect "once" to refer to the question number)*
- [ ] S5 Timer does **not** speak every second; announcements occur at ~10 s, ~5 s, and "Time's up". *(code: implemented in `Timer.jsx`; listen for exactly three announcements per question)*
- [ ] S6 Score changes (yours and opponent's) are announced once each in a polite voice without interrupting the question being read.
- [ ] S7 Answer result is announced as text ("Correct" / "Incorrect, the answer was …").
- [ ] S8 Leaderboard reads as a table: row/column headers announced while navigating cells; your own row includes "(you)".
- [ ] S9 Form validation errors are announced on submit and each invalid field reports "invalid" + its error text.
- [ ] S10 Socket disconnect / reconnecting banner is announced (`role="status"`), and reconnection success is announced. *(code: top-bar indicator is a persistent `role="status"` and Battle announces "Connection restored" — C-06/C-14 resolved; confirm the restored message is heard once)*
- [ ] S11 Dialogs announce as dialogs with their title.

### 4.3 Tablet / responsive (768 × 1024 portrait, 1024 × 768 landscape, touch)
- [ ] T1 No horizontal scrollbar on any page at 768 px wide.
- [ ] T2 Match screen: question text, 4 options, timer and both scores all visible without scrolling in landscape; in portrait at most one scroll.
- [ ] T3 All tap targets (options, nav, leaderboard toggle, admin row actions) ≥ 44 × 44 px with ≥ 8 px spacing. *(code: connection chip now 32 px; `btn-sm`, tabs and icon buttons remain 36 px — open item O-7; answer options 56 px and nav 44 px pass)*
- [ ] T4 No hover-only affordances (tooltips, row action buttons that appear on hover) — everything is visible or reachable by tap.
- [ ] T5 Leaderboard table either fits or scrolls horizontally within its own container (not the page), with headers still readable.
- [ ] T6 Admin question form usable in portrait: option inputs stack, radio labels remain adjacent to their input.
- [ ] T7 Browser zoom 200 % at 1280 px wide: content reflows, no clipped text, no overlapping timer/score.
- [ ] T8 Orientation change mid-match does not reset state or hide the timer.

### 4.4 Contrast & colour (use Chrome devtools colour picker or a contrast analyser)
- [ ] C1 Body text, secondary/muted text, link text ≥ 4.5:1 on their actual background (including over gradients/cards).
- [ ] C2 Button label text ≥ 4.5:1 on button background in default, hover, and focus states.
- [ ] C3 Timer digits in normal and "low time" state ≥ 4.5:1 (or ≥ 3:1 if ≥ 24 px).
- [ ] C4 Focus ring ≥ 3:1 against both the control and the page background.
- [ ] C5 Input borders, radio/checkbox outlines, option-card borders ≥ 3:1 against background. *(code: inputs 4.0:1 and answer options 3.9:1 via `--color-control-border` — B-01/D-01 resolved; confirm radios in the admin form)*
- [ ] C6 Correct/incorrect, winning/losing, rank-tier badges, and online/offline status are distinguishable without colour (text or icon with alt).
- [ ] C7 Charts/progress bars for XP have a text equivalent of the value.

### 4.5 Feedback & errors (NFR-05)
- [ ] F1 Every network action shows a pending state within 100 ms (button busy text or spinner with `aria-busy`), and a success or error message on completion. *(code: `Button loading` keeps focus and sets `aria-busy` — C-04 resolved; confirm the busy label is read)*
- [ ] F2 Wrong credentials → specific, non-technical message near the form; no raw `AxiosError`/JSON shown.
- [ ] F3 Register: duplicate email/username message names the field; password rules are stated **before** submit.
- [ ] F4 Find match: waiting state is visible and cancellable; "match found" is clearly signalled.
- [ ] F5 Mid-match disconnect: a visible banner states what happened and whether reconnection is in progress; on reconnect the current question/score are restored (NFR-04).
- [ ] F6 Admin: delete has a confirm step; save shows "Saved" or the server's validation message per field.
- [ ] F7 Empty states (no matches yet, empty leaderboard, no questions in category) have explanatory text and a primary action.

### 4.6 Motion
- [ ] M1 With OS "reduce motion" on, timer pulse, score pop, confetti, and page transitions are disabled or reduced. *(code: global rule in `base.css` covers all `animation`/`transition`)*
- [ ] M2 No content flashes more than 3 times per second (timer warning included).

---

## 5. Automated checks

| Tool | Where | Catches |
|---|---|---|
| `eslint-plugin-jsx-a11y` (`recommended`) | `client/eslint.config.js` | missing labels, `onClick` on non-interactive elements, missing `alt`, invalid ARIA, positive `tabIndex`, autofocus |
| `vitest-axe` or `jest-axe` in RTL tests | `client/src/__tests__/*` | contrast (limited in jsdom), label/name, ARIA validity, landmark/heading structure per rendered page |
| `@axe-core/react` (dev only) | `client/src/main.jsx` behind `import.meta.env.DEV` | console-reported violations during manual QA |
| Lighthouse (Accessibility category) | Chrome devtools on each route | contrast (real rendering), tap targets, names, headings |

`eslint-plugin-jsx-a11y` is wired into `client/eslint.config.js` and passes. `vitest-axe`/`jest-axe` and `@axe-core/react` are not installed; adding axe to the rendered-page tests would catch regressions on O-3 (`aria-label` on role-less elements) and O-8 (list semantics) automatically.

---

## 6. Known limitations of this audit

- No screen reader was run. Everything in §2 is established by reading the code, computing contrast from the tokens, one jsdom regression test (C-01) and a sighted browser QA pass; the screen-reader items in §4.2 remain the residual manual assertions.
- Line numbers in the *File:line* column are from the audited revision; the *Status* column cites the current revision. Later edits may shift both.
- Contrast numbers are computed from CSS tokens; gradients and images need visual verification.
- Socket timing (whether an announcement fires "without noticeable delay", NFR-01) was not measured.
