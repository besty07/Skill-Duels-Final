'use strict';

const { Match, User, WeeklyScore } = require('../models');
const { decideOutcome, xpBreakdownFor } = require('./scoring');
const { tierForXp } = require('../services/rankService');
const { evaluateBadges, badgeDoc, presentBadge } = require('../services/badgeService');
const { weekBounds, dayDiff } = require('../utils/time');

const WAIT_ATTEMPTS = 20; // × WAIT_MS = 5 s upper bound for a concurrent caller
const WAIT_MS = 250;
const STUCK_AFTER_MS = 30 * 1000; // a `finalizing` match older than this is resumed by the periodic sweep
const USER_GUARD_SIZE = 20; // settledMatchIds ring size on users
const WEEKLY_GUARD_SIZE = 50; // settledMatchIds ring size on weekly rows

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ignoreDuplicateKey = (err) => {
  if (!err || err.code !== 11000) throw err;
};

/**
 * Finalises a match exactly once and survives crashes / thrown errors at any point:
 *   1. claim    active → finalizing                       (compare-and-set; one winner)
 *   2. compute  outcome / XP / badges, persisted on the Match BEFORE any user write (once)
 *   3. apply    per-user $inc guarded by `settledMatchIds` (idempotent); weekly row likewise
 *   4. commit   finalizing → finished
 * `resume()` re-runs 2–4 for a match left in `finalizing`; every step is a no-op if already done.
 *
 * Participation gate: a player with zero accepted answers gets the result on their record but no
 * XP, badges or daily-streak credit; a match nobody answered is finalised as `abandoned`.
 */
function createResultService({ logger }) {
  async function finalize({ matchId, endReason, forfeiterId = null, now = Date.now(), resumeIfFinalizing = false }) {
    const claimed = await Match.findOneAndUpdate(
      { _id: matchId, status: 'active' },
      { $set: { status: 'finalizing', endReason, finishedAt: new Date(now), forfeiterId } },
      { new: true },
    );
    if (claimed) return settle(claimed);

    // Claim failed. The engine (sole owner of the live match) retries with `resumeIfFinalizing`
    // after a thrown error: a `finalizing` doc is then ours to settle (idempotent), no waiting.
    if (resumeIfFinalizing) {
      const existing = await Match.findById(matchId);
      if (!existing) return null;
      return existing.status === 'finalizing' ? settle(existing) : buildResult(existing);
    }

    // Another caller owns the finalisation. Wait (bounded) for the durable result.
    for (let i = 0; i < WAIT_ATTEMPTS; i += 1) {
      const existing = await Match.findById(matchId);
      if (!existing) return null;
      if (existing.status !== 'finalizing') return buildResult(existing);
      await sleep(WAIT_MS);
    }
    logger.warn(`finalize: match ${matchId} still finalizing after ${WAIT_ATTEMPTS * WAIT_MS} ms; the sweep will resume it`);
    return null;
  }

  /** Resume a match left in `finalizing` by a crash or a thrown error. Idempotent. */
  async function resume(matchId) {
    const match = await Match.findOne({ _id: matchId, status: 'finalizing' });
    if (!match) {
      const other = await Match.findById(matchId);
      return other ? buildResult(other) : null;
    }
    return settle(match);
  }

  async function settle(claimedMatch) {
    let match = claimedMatch;
    const finishedAt = match.finishedAt || new Date();
    const now = finishedAt.getTime();
    const { weekKey } = weekBounds(finishedAt);
    const answeredBy = (p) => match.answers.filter((a) => a.userId.equals(p.userId)).length;

    // ---- participation gate: nobody answered → void match (no XP, no stats) -----------------------
    if (match.players.every((p) => answeredBy(p) === 0)) {
      await Match.updateOne(
        { _id: match._id, status: 'finalizing' },
        { $set: { status: 'abandoned', endReason: 'abandoned', winnerId: null, draw: false, weekKey } },
      );
      match.status = 'abandoned';
      match.endReason = 'abandoned';
      match.winnerId = null;
      match.draw = false;
      match.weekKey = weekKey;
      return buildResult(match);
    }

    // ---- step 2: compute once; persist before touching any user ---------------------------------
    if (!match.players.every((p) => p.outcome)) {
      const users = await User.find({ _id: { $in: match.players.map((p) => p.userId) } });
      const byId = new Map(users.map((u) => [u._id.toString(), u]));
      const scored = match.players.map((p) => ({ userId: p.userId.toString(), score: p.score }));
      const forfeiterId = match.forfeiterId ? match.forfeiterId.toString() : null;
      const { winnerId, draw, outcomes } = decideOutcome(scored, { forfeiterId });
      const questionCount = match.questions.length;

      const players = match.players.map((p) => {
        const uid = p.userId.toString();
        const user = byId.get(uid);
        const outcome = outcomes[uid];
        if (!user) logger.warn(`finalize: user ${uid} missing; recording outcome without XP`);
        const answeredCount = answeredBy(p);
        const participated = Boolean(user) && answeredCount > 0;

        const stats = (user && user.stats) || {};
        const lastPlayed = stats.lastPlayedAt ? new Date(stats.lastPlayedAt).getTime() : null;
        const diff = lastPlayed === null ? null : dayDiff(lastPlayed, now);
        const isFirstToday = diff === null || diff >= 1;
        let dailyStreak = stats.dailyStreak || 0;
        if (diff === null || diff > 1) dailyStreak = 1;
        else if (diff === 1) dailyStreak += 1;
        else if (dailyStreak === 0) dailyStreak = 1;
        if (!participated) dailyStreak = stats.dailyStreak || 0; // no daily credit without participation
        const currentWinStreak = outcome === 'win' ? (stats.currentWinStreak || 0) + 1 : 0;

        const { items, total } = participated
          ? xpBreakdownFor({ outcome, correctCount: p.correctCount, questionCount, isFirstToday, dailyStreak })
          : { items: [], total: 0 };
        const xpBefore = user ? user.xp : p.xpBefore;
        const statsAfter = {
          matchesPlayed: (stats.matchesPlayed || 0) + 1,
          wins: (stats.wins || 0) + (outcome === 'win' ? 1 : 0),
          correctAnswers: (stats.correctAnswers || 0) + p.correctCount,
          currentWinStreak,
          dailyStreak,
        };
        const perfect = questionCount >= 3 && p.correctCount === questionCount;
        const newBadges = participated ? evaluateBadges(statsAfter, { perfect }, (user.badges || []).map((b) => b.key)) : [];
        return {
          userId: p.userId,
          username: p.username,
          xpBefore,
          score: p.score,
          correctCount: p.correctCount,
          outcome,
          xpEarned: total,
          xpAfter: xpBefore + total,
          tierBefore: tierForXp(xpBefore),
          tierAfter: tierForXp(xpBefore + total),
          xpBreakdown: items,
          newBadges,
          streakAfter: { win: currentWinStreak, daily: dailyStreak },
          answeredCount,
          participated,
        };
      });

      const persisted = await Match.findOneAndUpdate(
        { _id: match._id, status: 'finalizing', 'players.outcome': null },
        { $set: { players, winnerId, draw, weekKey } },
        { new: true },
      );
      match = persisted || (await Match.findById(match._id)); // lost the race → use the persisted computation
      if (!match) return null;
      if (match.status !== 'finalizing') return buildResult(match);
    }

    // ---- step 3: apply to users — idempotent per (user, match) ------------------------------------
    for (const p of match.players) {
      if (!p.outcome) continue;
      const w = p.outcome === 'win' ? 1 : 0;
      const l = p.outcome === 'loss' ? 1 : 0;
      const d = p.outcome === 'draw' ? 1 : 0;
      const streakWin = p.streakAfter && p.streakAfter.win != null ? p.streakAfter.win : 0;
      const update = {
        $inc: {
          xp: p.xpEarned,
          'stats.matchesPlayed': 1,
          'stats.wins': w,
          'stats.losses': l,
          'stats.draws': d,
          'stats.correctAnswers': p.correctCount,
          'stats.questionsAnswered': p.answeredCount || 0,
        },
        $set: { 'stats.currentWinStreak': streakWin },
        $max: { 'stats.bestWinStreak': streakWin },
        $push: { settledMatchIds: { $each: [match._id], $slice: -USER_GUARD_SIZE } },
      };
      if (p.participated) {
        update.$set['stats.dailyStreak'] = p.streakAfter && p.streakAfter.daily != null ? p.streakAfter.daily : 1;
        update.$set['stats.lastPlayedAt'] = match.finishedAt;
      }
      if (p.newBadges && p.newBadges.length) {
        update.$push.badges = { $each: p.newBadges.map((key) => badgeDoc(key, match.finishedAt)) };
      }
      await User.updateOne({ _id: p.userId, settledMatchIds: { $ne: match._id } }, update);

      if (!p.participated) continue; // nothing to add to the weekly board
      await WeeklyScore.updateOne(
        { userId: p.userId, weekKey: match.weekKey },
        { $setOnInsert: { xpEarned: 0, matchesPlayed: 0, wins: 0, settledMatchIds: [] } },
        { upsert: true },
      ).catch(ignoreDuplicateKey);
      await WeeklyScore.updateOne(
        { userId: p.userId, weekKey: match.weekKey, settledMatchIds: { $ne: match._id } },
        {
          $inc: { xpEarned: p.xpEarned, matchesPlayed: 1, wins: w },
          $push: { settledMatchIds: { $each: [match._id], $slice: -WEEKLY_GUARD_SIZE } },
        },
      );
    }

    // ---- step 4: commit -----------------------------------------------------------------------------
    await Match.updateOne({ _id: match._id, status: 'finalizing' }, { $set: { status: 'finished' } });
    match.status = 'finished';
    return buildResult(match);
  }

  function buildResult(match) {
    if (match.status !== 'finished' && match.status !== 'abandoned') return null;
    return {
      winnerId: match.winnerId ? match.winnerId.toString() : null,
      draw: match.draw,
      endReason: match.endReason,
      finishedAt: match.finishedAt ? match.finishedAt.getTime() : null,
      players: match.players.map((p) => ({
        userId: p.userId.toString(),
        username: p.username,
        score: p.score,
        correctCount: p.correctCount,
        outcome: p.outcome || null,
        xpEarned: p.xpEarned || 0,
        xpBefore: p.xpBefore,
        xpAfter: p.xpAfter == null ? p.xpBefore : p.xpAfter,
        tierBefore: p.tierBefore || tierForXp(p.xpBefore),
        tierAfter: p.tierAfter || tierForXp(p.xpBefore),
        xpBreakdown: (p.xpBreakdown || []).map((b) => ({ key: b.key, label: b.label, xp: b.xp })),
        newBadges: (p.newBadges || []).map((key) => presentBadge({ key, earnedAt: match.finishedAt })),
      })),
    };
  }

  /**
   * Boot / periodic sweep. `finalizing` matches are RESUMED (their XP may be partially applied);
   * `active` matches have no engine state in this process and are abandoned (no XP, per contract).
   * With `onlyOlderThanMs` set (periodic mode) only stuck finalisations are touched.
   */
  async function recoverStale({ now = Date.now(), onlyOlderThanMs = 0 } = {}) {
    const stuckFilter = { status: 'finalizing' };
    if (onlyOlderThanMs > 0) stuckFilter.updatedAt = { $lt: new Date(now - onlyOlderThanMs) };
    const stuck = await Match.find(stuckFilter).select('_id').lean();
    let resumed = 0;
    for (const m of stuck) {
      try {
        await resume(m._id);
        resumed += 1;
      } catch (err) {
        logger.error(`recoverStale: could not resume match ${m._id}`, err);
      }
    }
    let abandoned = 0;
    if (onlyOlderThanMs === 0) {
      const res = await Match.updateMany(
        { status: 'active' },
        { $set: { status: 'abandoned', endReason: 'abandoned', finishedAt: new Date(now) } },
      );
      abandoned = res.modifiedCount || 0;
    }
    return { resumed, abandoned };
  }

  /** Boot-time sweep used by server.js. Returns the number of abandoned matches. */
  async function abandonStale(now = Date.now()) {
    const { resumed, abandoned } = await recoverStale({ now });
    if (resumed) logger.warn(`resumed ${resumed} match(es) left in finalizing`);
    return abandoned;
  }

  return { finalize, resume, buildResult, recoverStale, abandonStale, STUCK_AFTER_MS };
}

module.exports = { createResultService };
