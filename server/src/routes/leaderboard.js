'use strict';

const express = require('express');
const { asyncHandler } = require('../utils/asyncHandler');
const { parsePagination } = require('../utils/pagination');

function leaderboardRouter({ leaderboardService }) {
  const router = express.Router();

  router.get(
    '/global',
    asyncHandler(async (req, res) => {
      const paging = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
      res.json(await leaderboardService.global(paging, req.user));
    }),
  );

  router.get(
    '/weekly',
    asyncHandler(async (req, res) => {
      const paging = parsePagination(req.query, { defaultLimit: 50, maxLimit: 100 });
      res.json(await leaderboardService.weekly(paging, req.user));
    }),
  );

  return router;
}

module.exports = { leaderboardRouter };
