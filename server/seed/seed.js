'use strict';

/**
 * Seed runner.
 *   node seed/seed.js            -> idempotent upsert of categories, questions, demo accounts
 *   node seed/seed.js --reset    -> drop categories/questions/matches/weekly scores first (users kept)
 *
 * Question bank: server/data/questions.json (unified format) plus any server/seed/data/*.json files
 * in the per-category format { category: {...}, questions: [...] }.
 */

const fs = require('fs');
const bcrypt = require('bcryptjs');
const path = require('path');
const { loadConfig } = require('../src/config/env');
const { createLogger } = require('../src/utils/logger');
const { connectDb, disconnectDb } = require('../src/db/connect');
const { User, Category, Question, Match, WeeklyScore } = require('../src/models');
const { createAuthService } = require('../src/services/authService');

// Demo credentials are for local development only. In production the seed requires
// ADMIN_EMAIL / ADMIN_PASSWORD and does not create demo players.
const DEMO_ADMIN = {
  username: process.env.ADMIN_USERNAME || 'admin',
  email: process.env.ADMIN_EMAIL || 'admin@skillduels.local',
  password: process.env.ADMIN_PASSWORD || 'Admin123!',
};
const DEMO_PLAYERS = [
  { username: 'ada', email: 'ada@skillduels.local', password: 'Player123!' },
  { username: 'linus', email: 'linus@skillduels.local', password: 'Player123!' },
  { username: 'grace', email: 'grace@skillduels.local', password: 'Player123!' },
];

function loadQuestionBank() {
  const categories = new Map(); // slug -> category meta
  const questions = []; // { categorySlug, text, options, correctIndex, difficulty, explanation, timeLimitMs }

  const unifiedPath = path.resolve(__dirname, '../data/questions.json');
  if (fs.existsSync(unifiedPath)) {
    const data = JSON.parse(fs.readFileSync(unifiedPath, 'utf8'));
    for (const c of data.categories || []) categories.set(c.slug, c);
    for (const q of data.questions || []) {
      questions.push({
        categorySlug: q.category,
        text: q.text || q.prompt,
        options: q.options,
        correctIndex: q.correctIndex,
        difficulty: q.difficulty || 'medium',
        explanation: q.explanation || '',
        timeLimitMs: q.timeLimitMs || 15000,
      });
    }
  }

  const perCategoryDir = path.resolve(__dirname, 'data');
  if (fs.existsSync(perCategoryDir)) {
    for (const file of fs.readdirSync(perCategoryDir).filter((f) => f.endsWith('.json'))) {
      const data = JSON.parse(fs.readFileSync(path.join(perCategoryDir, file), 'utf8'));
      const c = data.category || {};
      const slug = c.slug || Category.slugify(c.name || path.basename(file, '.json'));
      categories.set(slug, { ...categories.get(slug), ...c, slug });
      for (const q of data.questions || []) {
        questions.push({
          categorySlug: slug,
          text: q.text || q.prompt,
          options: q.options,
          correctIndex: q.correctIndex,
          difficulty: q.difficulty || 'medium',
          explanation: q.explanation || '',
          timeLimitMs: q.timeLimitMs || 15000,
        });
      }
    }
  }
  return { categories: [...categories.values()], questions };
}

async function upsertUser(authService, { username, email, password }, role, extra = {}, logger = console) {
  let user = await User.findOne({ email: email.toLowerCase() }).select('+passwordHash');
  if (!user) {
    ({ user } = await authService.createUser({ username, email, password, role }));
  } else if (user.role !== role) {
    // Never promote an account somebody else registered with this email: the seed only
    // elevates the account if it can prove ownership with the configured seed password.
    const owned = await bcrypt.compare(password, user.passwordHash);
    if (!owned) {
      logger.warn(`seed: ${email} already exists with a different password; not changing its role (${user.role})`);
      return user;
    }
    user.role = role;
    await user.save();
  }
  if (Object.keys(extra).length) {
    await User.updateOne({ _id: user._id }, { $set: extra });
    user = await User.findById(user._id);
  }
  return user;
}

async function runSeed({ logger = createLogger('info'), connect = true, reset = false, config = loadConfig() } = {}) {
  if (connect) await connectDb(config.mongoUri, logger);

  if (reset) {
    if (process.env.ALLOW_SEED_RESET !== 'true') {
      throw new Error('Refusing to reset: --reset wipes categories, questions, matches, weekly scores and player progress. Re-run with ALLOW_SEED_RESET=true to confirm.');
    }
    if (config.isProd) throw new Error('Refusing to reset a production database');
    await Promise.all([Category.deleteMany({}), Question.deleteMany({}), Match.deleteMany({}), WeeklyScore.deleteMany({})]);
    await User.updateMany({}, { $set: { xp: 0, badges: [], stats: {} } });
    logger.info('reset: cleared categories, questions, matches, weekly scores and player progress');
  }

  const bank = loadQuestionBank();
  if (!bank.categories.length) logger.warn('no question bank files found — only accounts will be seeded');

  // ---- categories
  const categoryIds = new Map();
  for (const c of bank.categories) {
    const doc = await Category.findOneAndUpdate(
      { slug: c.slug },
      { $set: { name: c.name, description: c.description || '', icon: c.icon || '🧠' }, $setOnInsert: { isActive: true } },
      { upsert: true, new: true },
    );
    categoryIds.set(c.slug, doc._id);
  }

  // ---- questions (upsert by categoryId + text)
  let inserted = 0;
  let updated = 0;
  for (const q of bank.questions) {
    const categoryId = categoryIds.get(q.categorySlug);
    if (!categoryId) {
      logger.warn(`skipping question with unknown category "${q.categorySlug}": ${q.text}`);
      continue;
    }
    const res = await Question.updateOne(
      { categoryId, text: q.text },
      {
        $set: {
          options: q.options,
          correctIndex: q.correctIndex,
          difficulty: q.difficulty,
          explanation: q.explanation,
          timeLimitMs: q.timeLimitMs,
        },
        $setOnInsert: { isActive: true },
      },
      { upsert: true },
    );
    if (res.upsertedCount) inserted += 1;
    else if (res.modifiedCount) updated += 1;
  }

  // ---- accounts
  const authService = createAuthService(config);
  if (config.isProd && (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD)) {
    throw new Error('In production the seed requires ADMIN_EMAIL and ADMIN_PASSWORD (demo credentials are disabled)');
  }
  await upsertUser(authService, DEMO_ADMIN, 'admin', {}, logger);
  if (!process.env.ADMIN_PASSWORD) {
    logger.warn('using the default demo admin password — set ADMIN_EMAIL/ADMIN_PASSWORD to override');
  }
  const demoProgress = [
    { xp: 1240, stats: { matchesPlayed: 14, wins: 9, losses: 4, draws: 1, correctAnswers: 71, questionsAnswered: 98, currentWinStreak: 2, bestWinStreak: 4, dailyStreak: 1 }, badges: ['first_match', 'first_win', 'five_wins'] },
    { xp: 860, stats: { matchesPlayed: 11, wins: 5, losses: 6, draws: 0, correctAnswers: 48, questionsAnswered: 77, currentWinStreak: 0, bestWinStreak: 2, dailyStreak: 1 }, badges: ['first_match', 'first_win', 'five_wins'] },
    { xp: 410, stats: { matchesPlayed: 6, wins: 2, losses: 3, draws: 1, correctAnswers: 25, questionsAnswered: 42, currentWinStreak: 1, bestWinStreak: 1, dailyStreak: 1 }, badges: ['first_match', 'first_win'] },
  ];
  for (let i = 0; i < DEMO_PLAYERS.length && !config.isProd; i += 1) {
    const existing = await User.findOne({ email: DEMO_PLAYERS[i].email });
    const extra = existing && existing.stats?.matchesPlayed > 0 && !reset
      ? {}
      : {
          xp: demoProgress[i].xp,
          stats: { ...demoProgress[i].stats, lastPlayedAt: new Date(Date.now() - 36 * 3600 * 1000) },
          badges: demoProgress[i].badges.map((key) => ({ key, earnedAt: new Date(Date.now() - 7 * 86400000) })),
        };
    await upsertUser(authService, DEMO_PLAYERS[i], 'player', extra, logger);
  }

  const summary = {
    categories: categoryIds.size,
    questionsInserted: inserted,
    questionsUpdated: updated,
    questionsTotal: await Question.countDocuments(),
    admin: `${DEMO_ADMIN.email} / ${process.env.ADMIN_PASSWORD ? '(ADMIN_PASSWORD from env)' : DEMO_ADMIN.password}`,
    players: config.isProd ? [] : DEMO_PLAYERS.map((p) => `${p.email} / ${p.password}`),
  };
  logger.info('seed complete', summary);
  if (connect) await disconnectDb();
  return summary;
}

if (require.main === module) {
  const reset = process.argv.includes('--reset');
  runSeed({ reset })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Seed failed:', err.message);
      if (/ECONNREFUSED|ServerSelection/i.test(String(err))) {
        console.error('MongoDB is not reachable. Start it, or point MONGO_URI at a running instance (see .env.example).');
      }
      process.exit(1);
    });
}

module.exports = { runSeed, loadQuestionBank, DEMO_ADMIN, DEMO_PLAYERS };
