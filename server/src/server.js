'use strict';

const http = require('http');
const { loadConfig } = require('./config/env');
const { createLogger } = require('./utils/logger');
const { connectDb, disconnectDb } = require('./db/connect');
const { createAuthService } = require('./services/authService');
const { createLeaderboardService } = require('./services/leaderboardService');
const { createResultService } = require('./game/resultService');
const { createMatchEngine } = require('./game/engine');
const { createMatchmaking } = require('./game/matchmaking');
const { createPresence } = require('./game/presence');
const { createIo, registerSocketHandlers } = require('./game/socket');
const { createApp } = require('./app');
const { ensureAdmin } = require('./services/bootstrapService');

/**
 * Creates a fully wired server (HTTP + Socket.IO) without listening.
 * @param {object} [options]
 * @param {object} [options.configOverrides] values that override process.env
 * @param {boolean} [options.connect=true] connect to MongoDB using config.mongoUri
 */
async function createServer({ configOverrides = {}, connect = true, logger: injectedLogger } = {}) {
  const config = loadConfig(configOverrides);
  const logger = injectedLogger || createLogger(config.isTest ? 'error' : config.logLevel);

  for (const w of config.warnings || []) logger.warn(w);
  if (connect) await connectDb(config.mongoUri, logger);

  const authService = createAuthService(config);
  const leaderboardService = createLeaderboardService();
  const resultService = createResultService({ logger });
  const presence = createPresence();

  // The Express app must be the HTTP server's request listener *before* Socket.IO attaches,
  // so that engine.io can intercept /socket.io/* polling requests ahead of Express.
  // Runtime services that depend on `io` are injected through a mutable context.
  const runtime = { engine: null, matchmaking: null, presence };
  const app = createApp({ config, logger, authService, leaderboardService, runtime });
  const httpServer = http.createServer(app);
  const io = createIo({ httpServer, config });
  const engine = createMatchEngine({ config, io, logger, resultService });
  const matchmaking = createMatchmaking({ config, io, logger, engine, presence });
  runtime.io = io;
  runtime.engine = engine;
  runtime.matchmaking = matchmaking;
  const socketLayer = registerSocketHandlers({ io, logger, authService, engine, matchmaking, presence });

  const abandoned = await resultService.abandonStale();
  if (abandoned) logger.warn(`marked ${abandoned} stale match(es) as abandoned`);
  await ensureAdmin(config, authService, logger);

  // Periodic sweep (every 15 s): retry finalisations that failed while the DB was unreachable, and
  // resume `finalizing` matches that a thrown error left behind.
  let sweepTick = 0;
  const sweep = setInterval(async () => {
    sweepTick += 1;
    try {
      if (engine.unsettledCount()) {
        const settled = await engine.settleUnsettled();
        if (settled) logger.warn(`sweep settled ${settled} match(es) after a database outage`);
      }
      if (sweepTick % 4 === 0) {
        const { resumed } = await resultService.recoverStale({ onlyOlderThanMs: resultService.STUCK_AFTER_MS });
        if (resumed) logger.warn(`sweep resumed ${resumed} stuck finalisation(s)`);
      }
    } catch (err) {
      logger.error('sweep failed', err);
    }
  }, 15 * 1000);
  if (sweep.unref) sweep.unref();

  async function listen(port = config.port) {
    await new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, () => {
        httpServer.off('error', reject);
        resolve();
      });
    });
    const address = httpServer.address();
    return typeof address === 'object' && address ? address.port : port;
  }

  async function close({ disconnect = connect } = {}) {
    clearInterval(sweep);
    socketLayer.shutdown();
    matchmaking.shutdown();
    await engine.shutdown(); // marks live matches abandoned + notifies players before sockets close
    await new Promise((resolve) => io.close(() => resolve())); // closes client sockets with 'transport close' (auto-reconnect)
    await new Promise((resolve) => (httpServer.listening ? httpServer.close(() => resolve()) : resolve()));
    if (disconnect) await disconnectDb();
  }

  return {
    config,
    logger,
    app,
    httpServer,
    io,
    engine,
    matchmaking,
    presence,
    authService,
    resultService,
    leaderboardService,
    listen,
    close,
  };
}

module.exports = { createServer };
