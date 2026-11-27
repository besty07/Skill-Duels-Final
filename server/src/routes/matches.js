'use strict';

const express = require('express');
const { Match } = require('../models');
const { asyncHandler } = require('../utils/asyncHandler');
const { notFound, forbidden } = require('../utils/errors');
const { validateObjectIdParam } = require('../middleware/validate');

function matchesRouter() {
  const router = express.Router();

  router.get(
    '/:matchId',
    validateObjectIdParam('matchId'),
    asyncHandler(async (req, res) => {
      const match = await Match.findById(req.params.matchId).select('+questions.correctIndex');
      if (!match) throw notFound('Match not found');
      const isParticipant = match.playerIds.some((id) => id.equals(req.user._id));
      if (!isParticipant && req.user.role !== 'admin') throw forbidden('Not a participant of this match');
      const out = match.toSummary();
      if (match.status === 'finished' || match.status === 'abandoned') {
        out.review = match.toReview();
      }
      res.json({ match: out });
    }),
  );

  return router;
}

module.exports = { matchesRouter };
