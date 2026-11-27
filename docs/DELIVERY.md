# SkillDuels — Delivery Package, Inventory & Caveats

This document tells the project owner exactly **what is being handed over, what is not, and what to check before relying on or redistributing it**. It is deliberately conservative: where something was not verified it says so. Requirement-by-requirement verification lives in `docs/ACCEPTANCE.md`; this file covers packaging, licensing and honest caveats only.

---

## 1. Spec deliverables → what is in the package

The specification (§7 "Expected Deliverables") lists five items.

| # | Spec §7 deliverable | Artefact(s) in this package | Status |
|---|---|---|---|
| 1 | Working prototype with quiz battles and leaderboards | `server/` (Express + Socket.IO + Mongoose: `src/app.js`, `src/server.js`, `src/index.js`, `src/game/*`, `src/routes/*`, `src/models/*`, `src/services/*`), `client/` (React 18 + Vite + TypeScript: `src/pages/*`, `src/components/*`, `src/context/*`, `src/hooks/*`), root `package.json` (npm workspaces), `docker-compose.yml`, `server/Dockerfile`, `.dockerignore`, `scripts/smoke.mjs` | Source delivered. Verification of behaviour: `docs/ACCEPTANCE.md`. No hosted instance is part of this package. |
| 2 | Backend APIs for player statistics, quiz management, score tracking | `server/src/routes/{auth,profile,categories,matches,leaderboard,badges,admin,health}.js`; interface contract `docs/CONTRACT.md`; reference `docs/API.md` | Source + docs delivered. Contract-vs-code divergences are itemised in `docs/API.md` §14. |
| 3 | Real-time updates via Socket.IO | `server/src/game/{socket,engine,matchmaking,presence,scoring,resultService}.js`, `client/src/lib/socket.ts`, `client/src/context/SocketContext.tsx`, `client/src/hooks/useMatch.ts`; `docs/REALTIME.md` | Source + docs delivered. |
| 4 | Frontend dashboard showing ranks and achievements | `client/src/pages/**` (incl. `admin/`, `auth/`), `client/src/components/{battle,layout,ui}/**`, `client/src/lib/rank.ts` | Source delivered. |
| 5 | Documentation **and a short demo video** | Docs: `README.md`, `server/README.md`, `client/README.md`, `docs/{ACCEPTANCE,ACCESSIBILITY,ADMIN,API,ARCHITECTURE,CONTENT,CONTRACT,DATABASE,DELIVERY,DEMO,GAMEPLAY,OPERATIONS,REALTIME,SECURITY,TEST_PLAN}.md`. Video: `docs/demo-assets/skillduels-demo.mp4` and `.webm` plus stills — see §4.1 | Docs delivered. **Video delivered** (≈ 2 minutes, 1080p) — `docs/DEMO.md` §4 is the authoritative description of the recording. |

**Tests delivered.** Server: `server/tests/{core.flow,scoring.unit}.test.js` (Jest, with `tests/setup/`) and `server/test/{api,realtime}.test.js` (Node's built-in `node --test`); `npm test` in `server/` runs both runners. Client: `client/src/__tests__/*.test.ts(x)` (Vitest + Testing Library). End-to-end smoke: `scripts/smoke.mjs`. Test strategy: `docs/TEST_PLAN.md`.

## 2. Package contents (source-only ZIP)

The deliverable is a **source-only ZIP**: everything needed to rebuild and run, nothing that `npm install`/`npm run build` regenerates, and nothing secret.

**Included**
- All source: `server/src`, `server/seed` (`seed.js`; `seed/data/` is an empty optional-overrides directory), `server/data` (`questions.json`, `validate_questions.py`), `server/tests`, `server/test`, `client/src`, `client/public`, `client/index.html`, configuration (`vite.config.ts`, `tsconfig*.json`, `client/eslint.config.js`, `server/.eslintrc.json`), `docker-compose.yml`, `server/Dockerfile`, `.dockerignore`, `scripts/smoke.mjs`.
- Manifests and lockfiles: root `package.json` + `package-lock.json`, `server/package.json`, `client/package.json` + `client/package-lock.json`. Lockfiles are kept on purpose — they make `npm ci` reproducible and `npm audit` meaningful, and contain no secrets.
- Placeholder environment files only: `.env.example` (root, primary), `server/.env.example` (optional overrides), `client/.env.example`. Values are defaults or `<placeholders>`.
- Documentation: the three READMEs and everything under `docs/`.
- Demo assets: `docs/demo-assets/` in full — the video (`skillduels-demo.mp4`, plus `skillduels-demo.webm`, a VP9 transcode of the same cut), `stills/` (one PNG per storyboard scene), `contact-sheet.png`, `poster.png`, `edl.json` / `timeline.json` (cut list and event timestamps from the run), `recording-run.log` (recorder provenance; contains no paths or secrets), and the recorder/composer scripts (`record-demo.mjs`, `compose.mjs`; these require Playwright and ffmpeg outside the repository and are not needed to run the app).
- `.gitignore` and `.dockerignore`.

**Excluded**
- `node_modules/` at all three levels (root workspace tree, `server/`, `client/`) — roughly 490 MB combined versus ≈ 2 MB of source and ≈ 12 MB of demo media. Reinstall with `npm install`.
- Build output: `client/dist/`, `*.tsbuildinfo`, `.vite/`.
- Real environment files: `.env`, `.env.local`, any `.env.*` other than `.env.example`.
- Keys/certificates, logs (the one exception is the demo recorder's `recording-run.log`, kept as provenance), coverage, editor/OS files, local MongoDB data directories (`mongo-data/`), previous archives.
- Internal build-process notes (`coordination/`). Their owner-facing content has been folded into `docs/`.

**Reinstall after unzip**
```bash
unzip skillduels-src.zip && cd skillduels
npm install                 # root + server + client workspaces
cp .env.example .env        # edit JWT_SECRET at minimum
npm run db:up               # docker compose up -d mongo   (or point MONGO_URI at your own MongoDB)
npm run seed                # idempotent demo content + development-only demo accounts (§4.3)
npm run dev                 # server :4000 + Vite client :5173
```
`README.md` is authoritative for commands; the above mirrors the root `package.json` scripts.

## 3. How to verify the package (copy-paste)

```bash
# 1. nothing installed/built/internal leaked in
unzip -l skillduels-src.zip | grep -c -E 'node_modules/|/dist/|\.env$|coordination/' ; echo "expect 0"

# 2. no secrets (placeholders in .env.example are expected and fine)
cd skillduels
grep -rniE 'mongodb(\+srv)?://[^<"[:space:]]+:[^<"[:space:]]+@|AKIA[0-9A-Z]{16}|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY' \
  --exclude-dir=node_modules --exclude=package-lock.json . ; echo "expect no output"

# 3. third-party licence summary of what `npm install` pulls in (optional, needs network)
npx license-checker-rseidelsohn --summary
npx license-checker-rseidelsohn --start client --summary

# 4. tests
npm test                    # server: Jest + node --test
npm test -w client          # client: Vitest
```
Before packaging, steps 1–3 were run against the source tree: no secrets, no real `.env` files, no build output; licence summary in §5.2.

## 4. Honest caveats

### 4.1 Demo video — delivered; read `docs/DEMO.md` §4 for what it shows
- The recording is a **real Playwright run of the real application** against a real MongoDB and the real Socket.IO server, with two logged-in players in separate browser contexts and an administrator context. Nothing is synthetic: no generated frames, no mocked responses; cuts, a title card and burned-in captions are the only post-production (`edl.json` lists every cut).
- Files: `skillduels-demo.mp4` (H.264, 1920×1080, ≈ 2 minutes, a few MB), one still per storyboard scene in `stills/`, `contact-sheet.png`, `poster.png`, `edl.json` (cut list), `timeline.json` (event timestamps logged during the run), `recording-run.log`, and `skillduels-demo.webm` (VP9 transcode of the same cut, for browsers that prefer it).
- `docs/DEMO.md` §4 "Recording status" is the authoritative account of the run (scenes covered, deviations from the storyboard). If that section and the files under `docs/demo-assets/` ever disagree, the files are the ground truth and §4 should be corrected — not the other way round.
- The video demonstrates gameplay; it is not a substitute for the acceptance evidence in `docs/ACCEPTANCE.md`.

### 4.2 Project licence — NOT specified (no `LICENSE` file, by decision)
- The specification names no licence, no copyright holder, and no organisation. Nobody involved in producing this package holds the rights needed to grant a licence on the owner's behalf; adding MIT/Apache-2.0/etc. unilaterally would hand third parties rights the owner never authorised.
- Therefore **no `LICENSE` file is included**. All three `package.json` files are `"private": true`; `client/package.json` carries `"license": "UNLICENSED"`, and root/server should carry the same (npm treats a missing field equivalently, so this is cosmetic). Under default copyright, "no licence" means **all rights reserved**: recipients may run and evaluate the software as agreed with the owner, but may not redistribute it.
- Owner action: choose a licence (for a portfolio project MIT is the common choice; for coursework check the institution's policy on sharing), add `LICENSE`, and set `"license"` in the three manifests. Until then, label it "License: not specified" wherever it is published.

### 4.3 Seed/demo credentials are public knowledge
- `server/seed/seed.js` and `docs/CONTRACT.md` §5 define an admin `admin@skillduels.local` / `Admin123!` and demo players (`ada@`, `linus@`, `grace@skillduels.local`, password `Player123!`) so a two-browser demo works out of the box. **They are in the repository and therefore in this document; treat them as compromised.** Never run the seed against a database reachable from the internet without changing them, and never reuse those passwords.
- Mitigation in code: under `NODE_ENV=production` the seed refuses to run unless `ADMIN_EMAIL`/`ADMIN_PASSWORD` are set and skips the demo players; the boot-time admin bootstrap (`server/src/services/bootstrapService.js`) reads credentials from the environment only. The fixed credentials are development-only by construction, not just by documentation. `docs/SECURITY.md` and `docs/ACCEPTANCE.md` (NFR-03) record this as an accepted, documented development-only design.
- `.env.example` ships `JWT_SECRET=dev-secret-change-me`; `server/src/config/env.js` refuses to start in `NODE_ENV=production` with that value or any secret shorter than 32 characters. It is **accepted in development**. Set a real secret before any shared deployment.
- `docker-compose.yml` (`app` profile) defaults `JWT_SECRET` to `change-me-in-production` and `SEED_ON_START=true` — fine for a laptop, not for a server; the Dockerfile sets `NODE_ENV=production`, so the compose default secret is rejected by the guard unless overridden.
- These are documented defaults, not leaked secrets; the secret scan (§3 step 2) is clean. They are listed here because anyone grepping for "password" will find them and should know they are intentional.

### 4.4 Third-party content and the question bank
- `server/data/questions.json` (45 questions, 15 per category: Technical, Aptitude, Logical Reasoning) was **written for this project**. No external question bank, textbook, or website was imported, and the file carries no third-party attribution because none is owed. Facts of the kind asked (HTTP status codes, percentages, syllogisms) are not copyrightable; the specific wording is the project's own. Provenance and format: `docs/CONTENT.md`.
- Accuracy was checked by `server/data/validate_questions.py` (schema, balance, independent answer re-computation where possible) — **not by a subject-matter expert**. Skim the bank before using it for anything graded.
- `seed.js` reads `server/data/questions.json` (the unified bank) **and** any `server/seed/data/*.json` (per-category overrides; directory empty). Both directories ship.
- Icons: `lucide-react` (ISC) and Unicode emoji. No bundled fonts, no Google Fonts/CDN calls, no third-party images. `client/public/favicon.svg` and everything in `docs/demo-assets/` depict this project only.

### 4.5 Specification PDF is clipped
- `SkillDuels_AI_Code_Agent_Spec.pdf` cuts three table cells at the right page edge **in the PDF text itself** (verified with two different PDF text extractors, so it is not a rendering issue): NFR-03 ends "…connection st", AC-02 ends "…without a", AC-06 ends "…is availab".
- They were read as "…connection strings must not be committed to source control", "…without a page refresh / manual action", and "…is available for selection in that match". These are the obvious completions but they are **reconstructions**. If an untruncated specification exists, confirm them.

### 4.6 Other things the owner should know
- **No git history.** The ZIP is a flat snapshot. `git init && git add -A && git commit` works immediately — `.gitignore` is already correct for that.
- **Docker image is built by the owner, not shipped.** `server/Dockerfile` uses `node:20-alpine` as base; no image is part of this package. `.dockerignore` excludes `docs/demo-assets/` from the build context (image size only).
- **Tests need network on first run.** Server tests use `mongodb-memory-server`, which downloads a MongoDB binary (~100 MB) into `~/.cache/mongodb-binaries/` on first `npm test` (set `MONGOMS_DOWNLOAD_DIR` to share a cache, or `MONGO_URI_TEST` to use your own MongoDB). That binary is **not** in the ZIP and is governed by MongoDB's SSPL, not by this project's (unspecified) licence — same as the `mongo:7` Docker image. Neither is redistributed here; both are runtime services the code connects to.
- **Prototype, not production.** Rate limiting, Helmet and CORS are configured, but there is no HTTPS termination, no refresh tokens or token revocation, no account recovery, no backups, no monitoring; game state is in-process (single server instance). `docs/SECURITY.md` and `docs/OPERATIONS.md` hold the audit findings and measured limits.
- **Optional Python.** `server/data/validate_questions.py` is a stand-alone Python 3 checker; it is not needed to run the app.
- **Deprecated transitive packages** are expected (`npm install` warns about e.g. old `glob`). They come from the toolchain (server: ESLint 8, Jest 29; client: ESLint 9, Vite 5), not from app code, and are not licence problems.
- **Feature completeness** (Must vs Should, per FR/NFR/AC) is reported in `docs/ACCEPTANCE.md` and `docs/ARCHITECTURE.md`; this document makes no claim about it.

### 4.7 Test, build and lint status
- **Server:** the full suite — 100 automated tests across Jest (`server/tests`, 19) and `node --test` (`server/test`, 81) — passes against a real `mongod` started by `mongodb-memory-server`. An independent out-of-tree two-client protocol probe (59 checks) also passes; all six acceptance criteria are verified at API/socket level (`docs/ACCEPTANCE.md` §1, §6).
- **Client:** `tsc -b` 0 errors, `vite build` succeeds, lint passes. The Vitest suite (20 files) was still being extended while this package was assembled; the final pass/fail count is recorded in `docs/ACCEPTANCE.md` §6 and should be read from there rather than from this document.
- **Lint:** `npm run lint` at the root runs both packages (`server/.eslintrc.json`, `client/eslint.config.js`) and passes per `docs/ACCEPTANCE.md`.
- **Browser-level walkthrough:** the two-browser acceptance procedure in `docs/ACCEPTANCE.md` §5 is documented; its human execution status is recorded there. The demo recording (§4.1) exercises the same path on real browsers but is evidence of gameplay, not a signed-off acceptance run.
- Re-run everything yourself after unzipping (§3 step 4).

## 5. Licensing

### 5.1 Project licence
**Not specified.** See §4.2. All `package.json` files are `"private": true`. No `LICENSE`, `COPYING`, or `NOTICE` file is part of this package.

### 5.2 Third-party npm packages (verified against the npm registry on 2026-10-06)

**Root** (`package.json`, workspaces tooling)

| Package | Version range | Licence | Role |
|---|---|---|---|
| concurrently | ^9.1.2 | MIT | dev — runs server + client together |

**Server** (`server/package.json`)

| Package | Version range | Licence | Role |
|---|---|---|---|
| express | ^4.21.2 | MIT | HTTP framework |
| socket.io | ^4.8.1 | MIT | realtime |
| mongoose | ^8.9.5 | MIT | MongoDB ODM |
| jsonwebtoken | ^9.0.2 | MIT | JWT (FR-01, NFR-03) |
| bcryptjs | ^2.4.3 | MIT (installed 2.4.3; v3.x relicensed to BSD-3-Clause — also permissive) | password hashing |
| helmet | ^8.0.0 | MIT | security headers |
| cors | ^2.8.5 | MIT | CORS |
| express-rate-limit | ^7.5.0 | MIT | auth rate limiting |
| morgan | ^1.10.0 | MIT | request logging |
| dotenv | ^16.4.5 | BSD-2-Clause | env loading |
| jest | ^29.7.0 | MIT | dev — tests |
| supertest | ^7.0.0 | MIT | dev — HTTP tests |
| mongodb-memory-server | ^10.1.4 | MIT (package); **downloads an SSPL MongoDB binary at test time, not redistributed** | dev — tests |
| socket.io-client | ^4.8.1 | MIT | dev — socket tests |
| nodemon | ^3.1.9 | MIT | dev |
| cross-env | ^7.0.3 | MIT | dev |
| eslint | ^8.57.1 | MIT | dev |

**Client** (`client/package.json`)

| Package | Version range | Licence | Role |
|---|---|---|---|
| react / react-dom | ^18.3.1 | MIT | UI |
| react-router-dom | ^6.27.0 | MIT | routing |
| @tanstack/react-query | ^5.59.0 | MIT | data fetching |
| socket.io-client | ^4.8.0 | MIT | realtime |
| lucide-react | ^0.447.0 | ISC | icons |
| vite / @vitejs/plugin-react | ^5.4.8 / ^4.3.2 | MIT | dev — build |
| typescript | ^5.6.2 | Apache-2.0 | dev |
| vitest / jsdom | ^2.1.2 / ^25.0.1 | MIT | dev — tests |
| @testing-library/react, /jest-dom, /user-event | ^16.0.1 / ^6.5.0 / ^14.5.2 | MIT | dev — tests |
| @types/node, @types/react, @types/react-dom | ^20 / ^18 / ^18 | MIT | dev — types |
| eslint / @eslint/js / typescript-eslint / globals | ^9.12.0 / ^9.12.0 / ^8.8.0 / ^15.9.0 | MIT | dev — lint |
| eslint-plugin-react-hooks / -react-refresh / -jsx-a11y | ^5.1.0-rc.0 / ^0.4.12 / ^6.10.0 | MIT | dev — lint (a11y plugin supports NFR-07) |

**Transitive tree summary** (`license-checker-rseidelsohn --summary` on the installed trees):

- Root + server tree (≈ 505 packages): MIT 412, ISC 36, Apache-2.0 23, BSD-3-Clause 17, BSD-2-Clause 9, (MIT OR CC0-1.0) 2, 0BSD 1, BlueOak-1.0.0 1, Python-2.0 1 (`argparse`, via js-yaml/ESLint), CC-BY-4.0 1 (`caniuse-lite` browser-support data), UNLICENSED 2 (**the project's own `skillduels` and `@skillduels/server` workspaces** — i.e. "no licence field", see §4.2).
- Client tree (≈ 192 packages): MIT 171, ISC 9, Apache-2.0 5, BSD-2-Clause 2, BSD-3-Clause 2, MIT-0 1, CC-BY-4.0 1 (`caniuse-lite`), UNLICENSED 1 (**`skillduels-client` itself**).
- **No GPL, LGPL, AGPL, SSPL, or unknown-licence package is present in either tree.** All third-party licences are permissive and compatible with any licence the owner later chooses (including keeping the project proprietary). Attribution obligations (MIT/ISC/BSD/Apache notices, CC-BY for `caniuse-lite` data) are satisfied by the licence files that `npm install` places in `node_modules/`; because the ZIP does not vendor `node_modules`, this package itself redistributes none of that code.

### 5.3 Runtime services and tools (not part of the package)
| Service / tool | Licence | How used |
|---|---|---|
| MongoDB server (`mongo:7` image, local install, or the `mongodb-memory-server` download) | SSPL-1.0 | Database the app connects to. Not bundled. SSPL obligations attach only to offering MongoDB itself as a service, which this project does not do. |
| Node.js ≥ 18.17 | MIT (+ bundled component licences) | Runtime. Not bundled. |
| Docker / Docker Compose | Apache-2.0 | Optional local convenience. Not bundled. |
| Playwright, ffmpeg | Apache-2.0; LGPL/GPL build-dependent | Used only to produce the demo video; not required to run the app; not bundled. |

## 6. Pre-release checklist for the owner

- [ ] Decide and add a `LICENSE`; set `"license"` in the three `package.json` files (§4.2).
- [ ] Rotate or delete the seed demo accounts before any non-local deployment (§4.3).
- [ ] Set a real `JWT_SECRET` (≥ 32 characters); run with `NODE_ENV=production` so the guards are active (§4.3).
- [ ] Confirm `docs/DEMO.md` §4 matches the files in `docs/demo-assets/` (§4.1).
- [ ] Run the §3 checks and tests on the ZIP you received.
- [ ] Read `docs/SECURITY.md`, `docs/OPERATIONS.md` and `docs/ACCEPTANCE.md` before describing the prototype's capabilities or exposing it beyond localhost.

---

## Packaging verification record

| Check | Result |
|---|---|
| Source/doc/demo files (excl. `node_modules`, build output, internal notes) | ≈ 210 |
| `node_modules` trees | 3 (≈ 490 MB combined) — excluded |
| Build output (`client/dist`, `*.tsbuildinfo`) | present in the working tree, excluded by `.gitignore` |
| Real env files (`.env`, `.env.local`, …) | none; 3 `.env.example` files, placeholders only |
| Secret scan (connection strings with credentials, cloud/API-key and chat-token shapes, PEM headers, raw JWTs) | 0 hits outside `node_modules`/lockfiles |
| Hard-coded demo credentials | present by design in `server/seed/seed.js`; disabled under `NODE_ENV=production` (§4.3) |
| Demo video | present: `docs/demo-assets/skillduels-demo.{mp4,webm}`, 1080p, ≈ 2 minutes (§4.1) |
| `LICENSE` file | absent by decision (§4.2) |
| Direct npm dependencies | all MIT / ISC / BSD-2 / BSD-3 / Apache-2.0 (§5.2) |
| Transitive npm dependencies | no GPL/LGPL/AGPL/SSPL/unknown in either tree (§5.2) |
| `.gitignore` dry run (`git add -n` on a copy with planted `.env`, keys, `dist/`, logs, stray media) | only intended files tracked; `.env.example`, lockfiles and `docs/demo-assets/**` retained |
| `git archive` dry run of the ZIP route | ≈ 200 files; zero `node_modules`/`coordination`/`.env`/`dist` entries |
