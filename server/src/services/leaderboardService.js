'use strict';

const { User, WeeklyScore } = require('../models');
const { tierForXp } = require('./rankService');
const { weekBounds } = require('../utils/time');

function createLeaderboardService() {
  // Position = 1 + number of users strictly ahead (same ordering as the global board).
  async function positionOf(user) {
    if (!user) return null;
    const ahead = await User.countDocuments({
      $or: [
        { xp: { $gt: user.xp } },
        { xp: user.xp, 'stats.wins': { $gt: user.stats?.wins || 0 } },
        { xp: user.xp, 'stats.wins': user.stats?.wins || 0, createdAt: { $lt: user.createdAt } },
        { xp: user.xp, 'stats.wins': user.stats?.wins || 0, createdAt: user.createdAt, _id: { $lt: user._id } },
      ],
    });
    return ahead + 1;
  }

  const toEntry = (u, position) => ({
    position,
    userId: u._id.toString(),
    username: u.username,
    xp: u.xp,
    tier: tierForXp(u.xp),
    wins: u.stats?.wins || 0,
    matchesPlayed: u.stats?.matchesPlayed || 0,
  });

  async function global({ page, limit, skip }, me) {
    const [users, total] = await Promise.all([
      User.find({}, { username: 1, xp: 1, stats: 1, createdAt: 1 })
        .sort({ xp: -1, 'stats.wins': -1, createdAt: 1, _id: 1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      User.countDocuments(),
    ]);
    const entries = users.map((u, i) => toEntry(u, skip + i + 1));
    const meEntry = me ? toEntry(me, await positionOf(me)) : null;
    return { entries, page, limit, total, me: meEntry };
  }

  async function weekly({ page, limit, skip }, me, now = new Date()) {
    const { weekKey, weekStart, weekEnd } = weekBounds(now);
    const [rows, total] = await Promise.all([
      WeeklyScore.find({ weekKey })
        .sort({ xpEarned: -1, wins: -1, updatedAt: 1, userId: 1 })
        .skip(skip)
        .limit(limit)
        .populate('userId', 'username xp')
        .lean(),
      WeeklyScore.countDocuments({ weekKey }),
    ]);
    const entries = rows
      .filter((r) => r.userId)
      .map((r, i) => ({
        position: skip + i + 1,
        userId: r.userId._id.toString(),
        username: r.userId.username,
        xpEarned: r.xpEarned,
        matchesPlayed: r.matchesPlayed,
        wins: r.wins,
        tier: tierForXp(r.userId.xp),
      }));

    let meEntry = null;
    if (me) {
      const mine = await WeeklyScore.findOne({ weekKey, userId: me._id }).lean();
      if (mine) {
        const ahead = await WeeklyScore.countDocuments({
          weekKey,
          $or: [
            { xpEarned: { $gt: mine.xpEarned } },
            { xpEarned: mine.xpEarned, wins: { $gt: mine.wins } },
            { xpEarned: mine.xpEarned, wins: mine.wins, updatedAt: { $lt: mine.updatedAt } },
            { xpEarned: mine.xpEarned, wins: mine.wins, updatedAt: mine.updatedAt, userId: { $lt: mine.userId } },
          ],
        });
        meEntry = {
          position: ahead + 1,
          userId: me._id.toString(),
          username: me.username,
          xpEarned: mine.xpEarned,
          matchesPlayed: mine.matchesPlayed,
          wins: mine.wins,
          tier: tierForXp(me.xp),
        };
      }
    }
    return { weekKey, weekStart, weekEnd, entries, page, limit, total, me: meEntry };
  }

  async function weeklyFor(userId, now = new Date()) {
    const { weekKey } = weekBounds(now);
    const mine = await WeeklyScore.findOne({ weekKey, userId }).lean();
    return {
      weekKey,
      xpEarned: mine ? mine.xpEarned : 0,
      matchesPlayed: mine ? mine.matchesPlayed : 0,
      wins: mine ? mine.wins : 0,
    };
  }

  return { positionOf, global, weekly, weeklyFor };
}

module.exports = { createLeaderboardService };
