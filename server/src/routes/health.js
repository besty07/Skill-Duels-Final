'use strict';

const express = require('express');
const { dbState } = require('../db/connect');

function healthRouter() {
  const router = express.Router();
  const startedAt = Date.now();
  router.get('/', (_req, res) => {
    const db = dbState();
    res.status(db === 'connected' ? 200 : 503).json({
      status: db === 'connected' ? 'ok' : 'degraded',
      db,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      serverTime: Date.now(),
    });
  });
  return router;
}

module.exports = { healthRouter };
