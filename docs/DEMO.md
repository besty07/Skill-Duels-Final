# SkillDuels — Demo Video & Script

> **Status: recorded.** `docs/demo-assets/skillduels-demo.mp4` (H.264, 1920x1080, 30 fps, 120.5 s, 4.3 MB) and `skillduels-demo.webm` (VP9, same cut, 5.8 MB) are a real screen recording of the running prototype — React client on Vite, Express + Socket.IO server, MongoDB — driven through a real headless Chromium. No mock-ups, no generated images, no edited frames. See §3 for exactly what post-production did and §4 for the verification performed.

This document covers the spec §7 deliverable *"Documentation and a short demo video explaining gameplay."*

| File (in `docs/demo-assets/`) | What it is |
|---|---|
| `skillduels-demo.mp4`, `skillduels-demo.webm` | The 2-minute demo (silent, captions burned in) |
| `poster.png` | A frame from the video (0:38, the live-score moment) for READMEs/slides |
| `stills/*.png` | 14 unedited screenshots taken during the same run (1280x960) |
| `contact-sheet.png` | The 14 stills on one sheet |
| `timeline.json` | Every event the recorder logged (ms since start): usernames, match URL, scores read from both players' DOM, admin save result |
| `edl.json` | The edit decision list the film was cut from (segment in/out points, captions) |
| `recording-run.log` | Console output of the recording run |
| `record-demo.mjs`, `compose.mjs` | The recorder and the ffmpeg composer (re-run instructions in §6) |

---

## 1. What the video shows (timecodes)

Two independent browser sessions act as the players: **Player A** `ada_xjmg` (registered live in the video) and **Player B** `linus` (a seeded account). A third session is the seeded **admin**. Timecodes are from `edl.json`.

| Time | View | What happens on screen | Spec |
|---|---|---|---|
| 0:00 | Title card | "SkillDuels — Real-time 1v1 quiz battles" | — |
| 0:04 | Player A | Registers (`ada_xjmg`): username, email, password, confirm → lands on the dashboard at 0 XP, Bronze | FR-01, FR-02 |
| 0:12 | Player B | Signs in as `linus` on a second session → own dashboard (Silver, own XP) | FR-01, NFR-03 |
| 0:16 | Player A | Opens **Duel**, picks category **Technical** from the list, clicks **Find match** → "Looking for an opponent in Technical…" | FR-08, FR-03 |
| 0:24 | Player B | Same category, **Find match** → both sessions enter `/battle/<same id>` | FR-03, AC-01 |
| 0:26 | Split | 3-second countdown, then **Question 1 of 7** — identical text and options on both sides, ring timer running. A answers at ~0:34; **B's screen shows "ada_xjmg · answered" and 136 points immediately**, B still at 0 (values read from both DOMs are in `timeline.json` → `q1_scores_after_A`). B then answers (wrong). | FR-04, FR-05, AC-01, AC-02, NFR-01 |
| 0:40 | Split | Question 2 — B answers first (+145 on A's screen), then A | AC-02 |
| 0:46 | Split | Question 3 — nobody answers. This question has a 30 s limit; the film shows its **last 7 s** (caption states "26 s skipped"). Timer reaches 0 → question closes → reveal → Question 4 appears on both sides | FR-04, AC-03 |
| 0:54 | Split | Question 4 — both answer; scores stay in sync | FR-05 |
| 0:58 | Split | Final question 7 (questions 5–6 skipped for brevity, stated in caption) | — |
| 1:06 | Split | Result on both sides: A **"You won the duel" 855–429, +130 XP** (Victory +50, 6 correct +60, first duel today +20) and new badges *Debut*, *First Blood*; B **"Lost this one" +45 XP** | AC-04, FR-02, FR-10 |
| 1:14 | Player A | Dashboard: Lifetime XP 130, rank Bronze, "5th of all players", recent duel, badges | FR-02 |
| 1:19 | Player A | **Leaderboard** (All time): ordered by XP — ada 1,240 · linus 1,010 · grace 410 · ada_xjmg 130 · … then the **This week** tab | FR-06, FR-07, AC-05 |
| 1:29 | Admin | Admin signs in → Admin **Overview** (players / categories / questions / live duels) | FR-09 |
| 1:37 | Admin | **Questions → New question**: category *Technical*, question text, four options, marks option 2 as correct, **Add question** → toast "Question added — it is available to the next duel in its category"; new row at the top of the list | FR-09, AC-06 |
| 1:57 | End card | Stack summary | — |

Why this order: it follows the spec's build order (auth → categories → matchmaking → timer → live sync → persistence → XP/rank → leaderboard → admin) so a reviewer can tick AC-01…AC-06 top to bottom.

---

## 2. Presenter script (for a live demo or a re-recording by hand)

Prerequisites: server + client running and seeded (`npm run seed`), two browser profiles (or one normal + one private window) so two JWT sessions coexist.

1. Window A → `/register` → create a player → point at **0 XP / Bronze** on the dashboard.
2. Window B → `/login` as `linus@skillduels.local` / `Player123!` (seeded).
3. Window A → **Duel** → Category *Technical* → **Find match** → "Looking for an opponent…".
4. Window B → **Duel** → *Technical* → **Find match** → both windows enter the match.
5. Put the windows side by side. Answer Q1 in A only; show B's score bar updating. Answer Q2 in B first. Let Q3 time out without answering. Answer the rest.
6. Result screen: read out the XP breakdown and badges on both sides.
7. Window A → **Dashboard** (XP/rank changed) → **Leaderboard** (All time, then This week).
8. Window A → Sign out → sign in as `admin@skillduels.local` / `Admin123!` → **Admin → Questions → New question** → fill → **Add question** → toast + new row.
9. Optional: start a match in that category; new questions are sampled from the database at match creation (CONTRACT §3.5), so the new one is eligible immediately.

Keyboard-only variant (NFR-07): every step is reachable with Tab/Enter; in the battle, keys 1–4 answer.

---

## 3. How the recording was made (and what was *not* done)

- **Recorder:** `docs/demo-assets/record-demo.mjs` — Playwright driving its own headless Chromium against `http://127.0.0.1:5173` (Vite dev server proxying `/api` and `/socket.io` to the Express server on `:4000`), with MongoDB 7.0.14 on `:27017`. Three isolated browser contexts (separate cookies/localStorage): Player A, Player B, Admin. Each context records 1280x960 video natively; stills are `page.screenshot()` from the same run.
- **The app was not modified** for the demo. The server ran with its defaults (7 questions, 15 s default limit; some seeded questions carry a 30 s limit, which is why Q3 is 30 s). Players were paired through the normal public queue.
- **One piece of knowledge a normal player does not have:** the script fetched the correct answers through the **admin** API (`GET /api/admin/questions`) so the scripted players could answer deliberately (A mostly right, B mixed). The players themselves received nothing extra — their browsers got the ordinary `match:state` payloads (no `correctIndex`) and sent ordinary `match:answer` events through the app's own client code. This is equivalent to a presenter who knows the question bank.
- **Post-production (`compose.mjs`, ffmpeg):** cut the three raw recordings at the timestamps logged in `timeline.json`; place A and B side by side for the match; burn in captions; add a plain title and end card; encode. Inside every segment, time runs at real speed. The only two jumps inside the match are stated in the captions (the first 26 s of Q3's countdown; questions 5–6). Nothing was re-ordered, slowed, sped up, retouched or synthesised.
- **Audio:** none. Captions carry the narration so the file plays silently in a README or a review.

---

## 4. Recording status and verification

**Recorded: yes.** Final take = run 4 of 4. Earlier takes were discarded for these reasons:

| Take | Why not shipped |
|---|---|
| run 1 | Admin form lost every keystroke after the first — a real client bug (`Dialog.jsx` focus effect re-ran on each re-render). Reported as I2; **fixed by the frontend owner** before run 3. |
| run 2 | Battle heading gained a hidden "Question N of 7:" prefix after run 1; the recorder's answer lookup missed, both players answered option 1 everywhere, and scores stayed 0 — nothing to show for AC-02. Recorder fixed. |
| run 3 | Admin tried to add a question whose text already existed from run 2; the server correctly returned `409 CONFLICT` and the dialog showed "Duplicate question". The recorder now picks an unused question text. |
| **run 4** | **Clean.** `timeline.json`: `admin_question_saved {dialogClosed: true, appearedInList: true, formError: null}`, `end {fieldsFilledInsteadOfTyped: 0}`. |

Checks performed on the shipped files:

- `ffprobe`: MP4 `h264 1920x1080 30 fps 120.50 s`; WebM `vp9 1920x1080 120.77 s`. Both play from the first frame (faststart).
- Frames inspected at 0:02, 0:09, 0:26, 0:34, 0:38, 0:46, 0:52, 0:66, 0:70, 0:80–0:83, 0:95–0:98, 1:52, 1:54, 1:56: captions legible, both panes legible at 100 %, no tofu glyphs, pages fully loaded within ~1 s of each cut (two cuts land on a brief, genuine loading skeleton).
- Evidence per acceptance criterion in `timeline.json` (run 4): `match_started` — both players at `/battle/6ac4f58c4c883246a7d7ea97`; every `qN_shown` has `sameOnB: true` (AC-01); `q1_scores_after_A` — A's DOM `me 136 / opp 0`, B's DOM `me 0 / opp 136` before B answered (AC-02); `q3_timeout_wait_start` → `q3_timed_out_and_advanced` with no answer event in between, next question rendered (AC-03); `result_shown` on both, dashboard XP 0 → 130 (AC-04); leaderboard rows `row-leaderboard-1..5` ordered by XP (AC-05); `admin_question_saved` + "available to the next duel" toast (AC-06).
- Automated suites (client and server) were green at the time of recording; this document does not re-claim those numbers — see `docs/ACCEPTANCE.md`.

Known caveats (truthful, visible in the video):

- Two cuts (dashboard at 1:14, admin overview at 1:29) start on the page's loading skeleton for about one second before data arrives.
- Q3 is a 30-second question; the film shows its last 7 seconds (captioned).
- Player A's rank tier stays Bronze after +130 XP (Silver starts at 500 XP per CONTRACT §1.4); the "5th of all players" position does change.
- Client console shows a React hooks warning during the match (`useEffect` dependency array changing length in the countdown hook) — not visible in the UI; logged for the client maintainers.

Environment note: the recording environment had no Docker and no system `mongod`; the database was a real `mongod 7.0.14` binary from the `mongodb-memory-server` cache, run as a normal daemon on `:27017` with a persistent data directory and seeded with `npm run seed`. That is the same server binary the integration tests use.

---

## 5. Asset inventory and sizes

```
docs/demo-assets/
  skillduels-demo.mp4      4.3 MB   1920x1080 h264 120.5 s
  skillduels-demo.webm     5.8 MB   1920x1080 vp9  120.8 s
  poster.png               0.4 MB   frame at 0:38
  contact-sheet.png        0.8 MB   14 stills
  stills/01…12 (14 PNG)    ~3.2 MB  1280x960 each, unedited
  timeline.json, edl.json, recording-run.log
  record-demo.mjs, compose.mjs
```

Packaging: these files must be **included** in the delivery archive (the default `.gitignore`/zip patterns that exclude `*.mp4` must not apply to `docs/demo-assets/`).

---

## 6. Re-running the recording

```bash
# 0. MongoDB on :27017 (Docker: `docker compose up -d mongo`; or any mongod binary)
# 1. seed + start the app from the repo root
npm run seed
npm run dev                      # server :4000 + client :5173

# 2. recorder tooling lives OUTSIDE the repo (Playwright + ffmpeg)
mkdir -p ~/demo-tooling && cd ~/demo-tooling && npm init -y && npm i playwright@1.58 && npx playwright install chromium

# 3. record (≈3 min) and compose (≈2 min)
BASE_URL=http://127.0.0.1:5173 API_URL=http://127.0.0.1:4000 OUT_DIR=~/demo-tooling/raw/run1 \
  node /path/to/skillduels/docs/demo-assets/record-demo.mjs
RAW_DIR=~/demo-tooling/raw/run1 OUT_DIR=/path/to/skillduels/docs/demo-assets \
  node /path/to/skillduels/docs/demo-assets/compose.mjs
```

Environment knobs: `TOOLING_DIR` (where Playwright is installed), `CHROME` (explicit Chromium binary; otherwise Playwright's bundled one), `CATEGORY` (default `Technical`), `ADMIN_EMAIL`/`ADMIN_PASSWORD`, `PLAYER_B_EMAIL`/`PLAYER_B_PASSWORD` (defaults are the seed accounts from `docs/CONTRACT.md` §5). The recorder refuses to run (exit 2) if `GET /api/health` is not `ok` or the client is unreachable — it never produces output from a non-running app.
