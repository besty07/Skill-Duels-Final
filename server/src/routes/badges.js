'use strict';

const express = require('express');
const { BADGES } = require('../services/badgeService');

function badgesRouter() {
  const router = express.Router();
  router.get('/', (_req, res) => res.json({ badges: BADGES.map((b) => ({ ...b })) }));
  return router;
}

module.exports = { badgesRouter };
