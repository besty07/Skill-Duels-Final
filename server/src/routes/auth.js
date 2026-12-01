'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { asyncHandler } = require('../utils/asyncHandler');

function authRouter({ config, authService, requireAuth, leaderboardService, runtime = {} }) {
  const router = express.Router();

  const makeLimiter = (windowMs, limit) =>
    config.isTest
      ? (_req, _res, next) => next()
      : rateLimit({
          windowMs,
          limit,
          standardHeaders: 'draft-7',
          legacyHeaders: false,
          handler: (_req, res) =>
            res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts, try again later' } }),
        });
  // Generous enough for a classroom behind one NAT, tight enough to blunt credential stuffing.
  const loginLimiter = makeLimiter(15 * 60 * 1000, 30);
  const registerLimiter = makeLimiter(60 * 60 * 1000, 30);

  router.post(
    '/register',
    registerLimiter,
    asyncHandler(async (req, res) => {
      const { username, email, password } = req.body || {};
      const { user, token } = await authService.register({ username, email, password });
      res.status(201).json({ token, user: user.toPublic({ includeEmail: true, includePrivate: true, position: await leaderboardService.positionOf(user) }) });
    }),
  );

  router.post(
    '/login',
    loginLimiter,
    asyncHandler(async (req, res) => {
      const { email, password } = req.body || {};
      const { user, token } = await authService.login({ email, password });
      res.json({ token, user: user.toPublic({ includeEmail: true, includePrivate: true, position: await leaderboardService.positionOf(user) }) });
    }),
  );

  // Signs the user out everywhere: revokes all tokens and drops their live sockets.
  router.post(
    '/logout',
    requireAuth,
    asyncHandler(async (req, res) => {
      await authService.revokeSessions(req.user._id);
      runtime.io?.in(`user:${req.user._id.toString()}`).disconnectSockets(true);
      res.status(204).end();
    }),
  );

  router.get(
    '/me',
    requireAuth,
    asyncHandler(async (req, res) => {
      res.json({ user: req.user.toPublic({ includeEmail: true, includePrivate: true, position: await leaderboardService.positionOf(req.user) }) });
    }),
  );

  return router;
}

module.exports = { authRouter };
