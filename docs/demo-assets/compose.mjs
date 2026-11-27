#!/usr/bin/env node
/**
 * SkillDuels demo composer.
 *
 * Turns the raw per-context recordings produced by record-demo.mjs into the final
 * ~2-minute film. Post-production is limited to: cutting segments at the timestamps
 * logged during the run, placing Player A / Player B side by side for the match,
 * burning in captions, and adding a plain title/end card. No frame is altered,
 * generated, or re-ordered relative to real time inside a segment. Where a wait is
 * skipped (the no-answer countdown), the caption says so.
 *
 * Usage:
 *   RAW_DIR=~/demo-tooling/raw/<stamp> OUT_DIR=/path/to/docs/demo-assets \
 *     node compose.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const RAW_DIR = process.env.RAW_DIR;
if (!RAW_DIR || !fs.existsSync(path.join(RAW_DIR, 'timeline.json'))) {
  console.error('RAW_DIR must point at a recorder output directory containing timeline.json');
  process.exit(2);
}
const OUT_DIR = process.env.OUT_DIR || path.resolve(path.dirname(new URL(import.meta.url).pathname));
const WORK = path.join(RAW_DIR, 'compose-work');
fs.mkdirSync(WORK, { recursive: true });

const FONT = '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf';
const FONT_BOLD = '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf';
const W = 1920, H = 1080, FPS = 30;
const BG = '0x0b1020';

const tl = JSON.parse(fs.readFileSync(path.join(RAW_DIR, 'timeline.json'), 'utf8'));
const marks = Object.fromEntries(tl.marks.map((m) => [m.label, m]));
const t = (label, offsetSec = 0) => (marks[label] ? marks[label].t / 1000 + offsetSec : null);
const vid = (name) => path.join(RAW_DIR, `${name}.webm`);
const startOf = (name) => (tl.pages[name]?.createdAt ?? 0) / 1000; // video local 0 == T0 + createdAt

const playerLabel = { A: `Player A · ${tl.players.A}`, B: `Player B · ${tl.players.B}`, C: `Admin · ${tl.players.admin}` };

// ---------- edit decision list ----------
// Each entry: { kind: 'card'|'single'|'split', src, from, to, captions: [{text, from, to}] } (times are T0-relative seconds)
const edl = [];
const push = (seg) => { if (seg.from != null && seg.to != null && seg.to - seg.from > 0.4) edl.push(seg); else console.log('skip segment (missing marks):', seg.name); };

edl.push({ kind: 'card', name: 'title', dur: 4, title: 'SkillDuels', sub: 'Real-time 1v1 quiz battles · live recording of the running prototype' });

push({ kind: 'single', name: 'register', src: 'A', from: t('A_register_start', 0.3), to: t('A_dashboard_seen'),
  captions: [{ text: 'Player A registers — a new profile starts at 0 XP  (FR-01, FR-02)' }] });

push({ kind: 'single', name: 'b-login', src: 'B', from: t('B_logged_in', -2.2), to: t('B_logged_in', 2.4),
  captions: [{ text: 'Player B signs in from a second, independent browser session' }] });

push({ kind: 'single', name: 'a-lobby', src: 'A', from: t('A_lobby_start'), to: t('A_queued', 2.4),
  captions: [{ text: 'Pick a skill category and look for an opponent  (FR-08, FR-03)' }] });

push({ kind: 'single', name: 'b-lobby', src: 'B', from: t('B_lobby_start'), to: t('match_started', 0.4),
  captions: [{ text: 'Player B queues in the same category — the server pairs them' }] });

// Match, question 1: A answers, B's screen updates live
push({ kind: 'split', name: 'q1', from: t('match_started'), to: t('q1_B_answered', 1.2),
  captions: [
    { text: 'Both players receive the same questions and countdown  (AC-01, FR-04)', from: t('match_started'), to: t('q1_A_answered') },
    { text: 'Player A answers; the score changes on Player B\'s screen instantly  (AC-02, FR-05)', from: t('q1_A_answered'), to: t('q1_B_answered', 1.2) },
  ] });

// Question 2: B answers first
push({ kind: 'split', name: 'q2', from: t('q2_shown'), to: t('q2_A_answered', 1.2),
  captions: [{ text: 'Question 2 — this time Player B answers first; Player A sees it live' }] });

// Question 3: nobody answers; show the last seconds of the countdown
const q3end = t('q3_timed_out_and_advanced');
const q3start = t('q3_timeout_wait_start');
if (q3end && q3start) {
  const show = Math.min(7, q3end - q3start);
  push({ kind: 'split', name: 'q3', from: q3end - show, to: q3end + 1.6,
    captions: [{ text: `Question 3 — nobody answers (${Math.round(q3end - q3start - show)} s skipped). Timer hits zero: the question closes and play advances  (AC-03)` }] });
}

// Remaining questions: show question 4 in full, then jump to the final question → result.
const qShown = tl.marks.filter((m) => /^q\d+_shown$/.test(m.label)).map((m) => Number(m.label.match(/\d+/)[0])).sort((a, b) => a - b);
const lastQ = qShown.length ? qShown[qShown.length - 1] : null;
if (lastQ && lastQ > 4) {
  push({ kind: 'split', name: 'q4', from: t('q4_shown'), to: t('q4_scores', 1.0) ?? t('q4_B_answered', 1.4),
    captions: [{ text: 'Question 4 — both answer; scores stay in sync on both screens' }] });
  const skipped = lastQ - 5 >= 1 ? (lastQ - 1 === 5 ? 'question 5' : `questions 5–${lastQ - 1}`) : null;
  push({ kind: 'split', name: 'last', from: t(`q${lastQ}_shown`, -0.3), to: t('result_shown', 0.3),
    captions: [{ text: `Final question (${skipped ? `${skipped} skipped for brevity` : 'no cut'}) — match about to finish` }] });
} else {
  push({ kind: 'split', name: 'rest', from: t('q4_shown'), to: t('result_shown', 0.3),
    captions: [{ text: 'Remaining questions — scores stay in sync for both players' }] });
}

push({ kind: 'split', name: 'result', from: t('result_shown', 0.3), to: t('result_seen'),
  captions: [{ text: 'Match finished — result recorded, XP awarded to both players  (AC-04, FR-10)' }] });

push({ kind: 'single', name: 'dashboard', src: 'A', from: t('A_dashboard_after_start', 0.2), to: t('A_leaderboard_start'),
  captions: [{ text: 'Player A\'s profile now shows the new XP and rank  (FR-02)' }] });

push({ kind: 'single', name: 'leaderboard', src: 'A', from: t('A_leaderboard_start'), to: t('A_leaderboard_done'),
  captions: [{ text: 'Global leaderboard ordered by XP  (FR-06, AC-05)', from: t('A_leaderboard_start'), to: t('A_leaderboard_weekly') ?? t('A_leaderboard_done') },
             ...(t('A_leaderboard_weekly') ? [{ text: 'Weekly rankings  (FR-07)', from: t('A_leaderboard_weekly'), to: t('A_leaderboard_done') }] : [])] });

push({ kind: 'single', name: 'admin-login', src: 'C', from: t('admin_logged_in', -2.0), to: t('admin_panel_open', 1.2),
  captions: [{ text: 'An administrator signs in and opens the admin panel  (FR-09)' }] });

push({ kind: 'single', name: 'admin-question', src: 'C', from: t('admin_panel_open', 1.2), to: t('admin_done'),
  captions: [{ text: 'Admin adds a question to a category — available to the very next match  (FR-09, AC-06)' }] });

edl.push({ kind: 'card', name: 'end', dur: 3.5, title: 'SkillDuels', sub: 'React · Node/Express · MongoDB · Socket.IO  —  setup and docs in the repository' });

// ---------- ffmpeg helpers ----------
function run(args, label) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0) { console.error(`ffmpeg failed: ${label}`); process.exit(1); }
}
let textN = 0;
function textFile(s) { const p = path.join(WORK, `t${textN++}.txt`); fs.writeFileSync(p, s); return p; }
function drawText(text, { size = 38, y, x = '(w-text_w)/2', color = 'white', box = true, boxColor = 'black@0.60', font = FONT, enable } = {}) {
  const parts = [`drawtext=fontfile=${font}`, `textfile=${textFile(text)}`, `fontsize=${size}`, `fontcolor=${color}`, `x=${x}`, `y=${y}`];
  if (box) parts.push('box=1', `boxcolor=${boxColor}`, 'boxborderw=16');
  if (enable) parts.push(`enable='between(t\\,${enable[0].toFixed(2)}\\,${enable[1].toFixed(2)})'`);
  return parts.join(':');
}
const ENC = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-threads', '2', '-an'];

// Layout constants
const SINGLE = { w: 1227, h: 920, x: Math.round((W - 1227) / 2), y: 70 };
const PANE = { w: 940, h: 705, gap: 20 };
PANE.x1 = Math.round((W - (PANE.w * 2 + PANE.gap)) / 2); PANE.x2 = PANE.x1 + PANE.w + PANE.gap; PANE.y = 70 + Math.round((920 - PANE.h) / 2);

function captionFilters(seg, segFrom) {
  return (seg.captions || []).map((c) => {
    const a = (c.from ?? seg.from) - segFrom, b = (c.to ?? seg.to) - segFrom;
    return drawText(c.text, { size: 38, y: 'h-96', enable: [Math.max(0, a), Math.max(0, b)] });
  });
}

const pieces = [];
edl.forEach((seg, i) => {
  const out = path.join(WORK, `seg${String(i).padStart(2, '0')}-${seg.name}.mp4`);
  if (seg.kind === 'card') {
    const vf = [
      drawText(seg.title, { size: 110, y: '(h/2)-120', font: FONT_BOLD, box: false }),
      drawText(seg.sub, { size: 40, y: '(h/2)+30', box: false, color: '0xcbd5e1' }),
    ].join(',');
    run(['-f', 'lavfi', '-i', `color=c=${BG}:s=${W}x${H}:d=${seg.dur}:r=${FPS}`, '-vf', vf, ...ENC, out], seg.name);
  } else if (seg.kind === 'single') {
    const local = seg.from - startOf(seg.src);
    const dur = seg.to - seg.from;
    const vf = [
      `[0:v]scale=${SINGLE.w}:${SINGLE.h}:flags=lanczos[app]`,
      `color=c=${BG}:s=${W}x${H}:r=${FPS}:d=${dur.toFixed(3)}[bg]`,
      `[bg][app]overlay=${SINGLE.x}:${SINGLE.y}:shortest=1[v0]`,
      `[v0]${drawText(playerLabel[seg.src], { size: 30, y: 18, x: SINGLE.x, box: true, boxColor: '0x1e293b@0.9' })}[v1]`,
      ...captionFilters(seg, seg.from).map((f, k, arr) => `[v${k + 1}]${f}[v${k + 2}]`),
    ];
    const last = `[v${(seg.captions || []).length + 1}]`;
    run(['-ss', local.toFixed(3), '-t', dur.toFixed(3), '-i', vid(seg.src), '-filter_complex', vf.join(';'), '-map', last, ...ENC, out], seg.name);
  } else if (seg.kind === 'split') {
    const dur = seg.to - seg.from;
    const la = seg.from - startOf('A'), lb = seg.from - startOf('B');
    const vf = [
      `[0:v]scale=${PANE.w}:${PANE.h}:flags=lanczos[a]`,
      `[1:v]scale=${PANE.w}:${PANE.h}:flags=lanczos[b]`,
      `color=c=${BG}:s=${W}x${H}:r=${FPS}:d=${dur.toFixed(3)}[bg]`,
      `[bg][a]overlay=${PANE.x1}:${PANE.y}:shortest=1[v0]`,
      `[v0][b]overlay=${PANE.x2}:${PANE.y}[v1]`,
      `[v1]${drawText(playerLabel.A, { size: 30, y: 18, x: PANE.x1, boxColor: '0x1e293b@0.9' })}[v2]`,
      `[v2]${drawText(playerLabel.B, { size: 30, y: 18, x: PANE.x2, boxColor: '0x1e293b@0.9' })}[v3]`,
      ...captionFilters(seg, seg.from).map((f, k) => `[v${k + 3}]${f}[v${k + 4}]`),
    ];
    const last = `[v${(seg.captions || []).length + 3}]`;
    run(['-ss', la.toFixed(3), '-t', dur.toFixed(3), '-i', vid('A'), '-ss', lb.toFixed(3), '-t', dur.toFixed(3), '-i', vid('B'), '-filter_complex', vf.join(';'), '-map', last, ...ENC, out], seg.name);
  }
  pieces.push(out);
  console.log('segment', seg.name, seg.kind === 'card' ? `${seg.dur}s` : `${(seg.to - seg.from).toFixed(1)}s`);
});

// ---------- concat + encode ----------
const list = path.join(WORK, 'concat.txt');
fs.writeFileSync(list, pieces.map((p) => `file '${p}'`).join('\n'));
const mp4 = path.join(OUT_DIR, 'skillduels-demo.mp4');
const webm = path.join(OUT_DIR, 'skillduels-demo.webm');
run(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', mp4], 'concat');
run(['-i', mp4, '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '36', '-row-mt', '1', '-cpu-used', '8', '-deadline', 'realtime', '-threads', '2', '-an', webm], 'webm');

const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', mp4], { encoding: 'utf8' }).stdout.trim();
console.log(`\nfinal: ${mp4} (${probe}s), ${webm}`);
fs.writeFileSync(path.join(OUT_DIR, 'edl.json'), JSON.stringify({ rawDir: RAW_DIR, durationSec: Number(probe), segments: edl.map((s) => ({ name: s.name, kind: s.kind, from: s.from, to: s.to, dur: s.dur, captions: (s.captions || []).map((c) => c.text) })) }, null, 2));
