'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const { createAuthMiddleware } = require('./middleware/auth');
const { createErrorHandler, notFoundHandler } = require('./middleware/errorHandler');
const { healthRouter } = require('./routes/health');
const { authRouter } = require('./routes/auth');
const { categoriesRouter } = require('./routes/categories');
const { leaderboardRouter } = require('./routes/leaderboard');
const { profileRouter } = require('./routes/profile');
const { matchesRouter } = require('./routes/matches');
const { badgesRouter } = require('./routes/badges');
const { adminRouter } = require('./routes/admin');

/**
 * Builds the Express application. All dependencies are injected so tests can construct it directly.
 */
function createApp({ config, logger, authService, leaderboardService, runtime = {} }) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: config.serveClient
        ? {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'"],
              styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com', 'https://api.fontshare.com'],
              fontSrc: ["'self'", 'https://fonts.gstatic.com', 'https://cdn.fontshare.com', 'data:'],
              imgSrc: ["'self'", 'data:', 'blob:'],
              connectSrc: ["'self'", 'ws:', 'wss:'],
            },
          }
        : false,
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(
    cors({
      origin: (origin, cb) => {
        // Allow same-origin / non-browser clients (no Origin header) and configured origins.
        if (!origin || config.clientOrigins.includes(origin) || config.clientOrigins.includes('*')) return cb(null, true);
        return cb(null, false);
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '200kb' }));
  if (!config.isTest) {
    app.use(morgan(config.isProd ? 'combined' : 'dev'));
    app.use(
      '/api',
      rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 1200,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: (_req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests' } }),
      }),
    );
  }

  const { requireAuth, requireRole } = createAuthMiddleware(authService);

  app.use('/api/health', healthRouter());
  app.use('/api/auth', authRouter({ config, authService, requireAuth, leaderboardService, runtime }));

  // Everything below requires a valid token.
  app.use('/api/categories', requireAuth, categoriesRouter());
  app.use('/api/leaderboard', requireAuth, leaderboardRouter({ leaderboardService }));
  app.use('/api/profile', requireAuth, profileRouter({ leaderboardService }));
  app.use('/api/matches', requireAuth, matchesRouter());
  app.use('/api/badges', requireAuth, badgesRouter());
  app.use('/api/admin', requireAuth, requireRole('admin'), adminRouter({ runtime, requireAuth, requireRole, logger }));

  app.use('/api', notFoundHandler);

  // Optionally serve the built React client (single-container deployment).
  if (config.serveClient) {
    const { clientDist } = config;
    if (fs.existsSync(clientDist)) {
      // Asset names carry a content hash, so a given name never changes and can be kept for good.
      app.use('/assets', express.static(path.join(clientDist, 'assets'), { immutable: true, maxAge: '1y' }));
      // An asset that is gone (replaced by a newer deploy) must not be answered with the page.
      app.use('/assets', (_req, res) => res.status(404).type('text').send('Not found'));
      // Everything else, above all the page that names the assets, is checked on every visit.
      const revalidate = (res) => res.setHeader('Cache-Control', 'no-cache');
      app.use(express.static(clientDist, { index: 'index.html', setHeaders: revalidate }));
      app.get('*', (_req, res) => {
        revalidate(res);
        res.sendFile(path.join(clientDist, 'index.html'), { cacheControl: false });
      });
      logger.info(`serving client from ${clientDist}`);
    } else {
      logger.warn(`SERVE_CLIENT is set but ${clientDist} does not exist (run "npm run build" first)`);
    }
  }

  app.use(createErrorHandler(logger));
  return app;
}

module.exports = { createApp };
