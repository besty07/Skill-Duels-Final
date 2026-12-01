'use strict';

const express = require('express');
const { User, Match } = require('../models');
const { asyncHandler } = require('../utils/asyncHandler');
const { notFound } = require('../utils/errors');
const { parsePagination } = require('../utils/pagination');
const { validateObjectIdParam } = require('../middleware/validate');

function profileRouter({ leaderboardService }) {
  const router = express.Router();

  const recentMatches = (userId, limit = 5) =>
    Match.find({ playerIds: userId, status: { $in: ['finished', 'abandoned'] } })
      .sort({ finishedAt: -1 })
      .limit(limit);

  const buildProfile = async (user, { includeEmail, includePrivate = false }) => {
    const [position, weekly, matches] = await Promise.all([
      leaderboardService.positionOf(user),
      leaderboardService.weeklyFor(user._id),
      recentMatches(user._id),
    ]);
    return {
      user: user.toPublic({ includeEmail, includePrivate, position }),
      weekly,
      recentMatches: matches.map((m) => m.toSummary()),
    };
  };

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.json(await buildProfile(req.user, { includeEmail: true, includePrivate: true }));
    }),
  );

  router.post(
    '/onboarding',
    asyncHandler(async (req, res) => {
      await User.updateOne({ _id: req.user._id }, { $set: { onboardingPending: false } });
      res.status(204).end();
    }),
  );

  router.get(
    '/history',
    asyncHandler(async (req, res) => {
      const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
      const filter = { playerIds: req.user._id, status: { $in: ['finished', 'abandoned'] } };
      const [matches, total] = await Promise.all([
        Match.find(filter).sort({ finishedAt: -1 }).skip(skip).limit(limit),
        Match.countDocuments(filter),
      ]);
      res.json({ matches: matches.map((m) => m.toSummary()), page, limit, total });
    }),
  );

  router.get(
    '/:userId',
    validateObjectIdParam('userId'),
    asyncHandler(async (req, res) => {
      const user = await User.findById(req.params.userId);
      if (!user) throw notFound('User not found');
      const isSelf = user._id.equals(req.user._id);
      res.json(await buildProfile(user, { includeEmail: isSelf || req.user.role === 'admin', includePrivate: isSelf }));
    }),
  );

  return router;
}

module.exports = { profileRouter };
