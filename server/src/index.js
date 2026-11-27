'use strict';

const { createServer } = require('./server');
const { isDatabaseEmpty } = require('./services/bootstrapService');

async function main() {
  const server = await createServer();
  const { config, logger } = server;

  if (config.seedOnStart && (await isDatabaseEmpty())) {
    logger.info('database is empty and SEED_ON_START=true — seeding demo content');
    // Lazy require: the seed module is only needed here.
    // eslint-disable-next-line global-require
    const { runSeed } = require('../seed/seed');
    await runSeed({ logger, connect: false });
  }

  const port = await server.listen();
  logger.info(`SkillDuels server listening on http://localhost:${port} (${config.nodeEnv})`);
  logger.info(`MongoDB: ${config.mongoUri.replace(/\/\/([^:@/]+):([^@/]+)@/, '//$1:***@')}`);

  const shutdown = async (signal) => {
    logger.info(`${signal} received, shutting down`);
    try {
      await server.close();
      process.exit(0);
    } catch (err) {
      logger.error('error during shutdown', err);
      process.exit(1);
    }
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Fatal: server failed to start');
  console.error(err && err.message ? err.message : err);
  if (/ECONNREFUSED|MongooseServerSelectionError|getaddrinfo/i.test(String(err))) {
    console.error('\nMongoDB is not reachable. Start it with:  docker compose up -d mongo\n' +
      'or point MONGO_URI at a running instance (see .env.example).');
  }
  process.exit(1);
});
