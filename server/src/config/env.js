'use strict';

const path = require('path');
const dotenv = require('dotenv');

// Load .env from the repo root first, then server/.env (server overrides root).
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env'), override: true });

const toInt = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
};

const toBool = (value, fallback = false) => {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
};

function parseTrustProxy(value) {
  if (value === undefined || value === null || value === '' || ['0', 'false', 'off', 'no'].includes(String(value).toLowerCase())) return false;
  if (['1', 'true', 'on', 'yes'].includes(String(value).toLowerCase())) return 1;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : String(value);
}

function loadConfig(overrides = {}) {
  const env = { ...process.env, ...overrides };
  const nodeEnv = env.NODE_ENV || 'development';
  const config = {
    nodeEnv,
    isProd: nodeEnv === 'production',
    isTest: nodeEnv === 'test',
    port: toInt(env.PORT, 4000),
    mongoUri: env.MONGO_URI || 'mongodb://localhost:27017/skillduels',
    jwtSecret: env.JWT_SECRET || 'dev-secret-change-me',
    jwtExpiresIn: env.JWT_EXPIRES_IN || '1d',
    clientOrigins: (env.CLIENT_ORIGIN || 'http://localhost:5173')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    match: {
      questionCount: Math.max(1, toInt(env.MATCH_QUESTION_COUNT, 7)),
      countdownMs: Math.max(0, toInt(env.MATCH_COUNTDOWN_MS, 3000)),
      revealMs: Math.max(0, toInt(env.MATCH_REVEAL_MS, 3000)),
      questionMs: Math.max(1000, toInt(env.MATCH_QUESTION_MS, 15000)),
      // Optional upper bound applied to every question (used by tests / blitz setups). 0 = no cap.
      questionMsCap: Math.max(0, toInt(env.MATCH_QUESTION_MS_CAP, 0)),
      roomTtlMs: Math.max(10000, toInt(env.ROOM_TTL_MS, 600000)),
    },
    admin: {
      email: env.ADMIN_EMAIL || null,
      password: env.ADMIN_PASSWORD || null,
      username: env.ADMIN_USERNAME || 'admin',
    },
    seedOnStart: toBool(env.SEED_ON_START, false),
    serveClient: toBool(env.SERVE_CLIENT, false),
    // Where the built client is served from. The default is the repository's client/dist.
    clientDist: env.CLIENT_DIST || path.resolve(__dirname, '../../../client/dist'),
    logLevel: env.LOG_LEVEL || 'info',
    // Express `trust proxy` setting. Off by default; set to e.g. `1` or `loopback` behind a reverse proxy.
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
  };

  if (config.isProd) {
    if (config.jwtSecret === 'dev-secret-change-me' || config.jwtSecret.length < 32) {
      throw new Error('JWT_SECRET must be set to a strong value (>= 32 characters) when NODE_ENV=production');
    }
    if (config.seedOnStart && !(config.admin.email && config.admin.password)) {
      // In production the seed may only run with explicit admin credentials (it never creates demo players there).
      config.seedOnStart = false;
      config.warnings = [...(config.warnings || []), 'SEED_ON_START is ignored in production unless ADMIN_EMAIL and ADMIN_PASSWORD are set'];
    }
  }
  return config;
}

module.exports = { loadConfig };
