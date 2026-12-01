'use strict';

const mongoose = require('mongoose');
const { rankInfo } = require('../services/rankService');
const { presentBadge } = require('../services/badgeService');

const statsSchema = new mongoose.Schema(
  {
    matchesPlayed: { type: Number, default: 0 },
    wins: { type: Number, default: 0 },
    losses: { type: Number, default: 0 },
    draws: { type: Number, default: 0 },
    correctAnswers: { type: Number, default: 0 },
    questionsAnswered: { type: Number, default: 0 },
    currentWinStreak: { type: Number, default: 0 },
    bestWinStreak: { type: Number, default: 0 },
    dailyStreak: { type: Number, default: 0 },
    lastPlayedAt: { type: Date, default: null },
  },
  { _id: false },
);

const badgeSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    earnedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const userSchema = new mongoose.Schema(
  {
    username: { type: String, required: true, trim: true, minlength: 3, maxlength: 20 },
    usernameLower: { type: String, required: true, unique: true },
    email: { type: String, required: true, lowercase: true, trim: true, unique: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ['player', 'admin'], default: 'player' },
    // Bumped on logout: tokens carrying an older version stop being accepted.
    tokenVersion: { type: Number, default: 0 },
    // True from public registration until the welcome flow is finished or skipped.
    onboardingPending: { type: Boolean, default: false },
    xp: { type: Number, default: 0, min: 0 },
    badges: { type: [badgeSchema], default: [] },
    stats: { type: statsSchema, default: () => ({}) },
    // Ring of recently settled match ids: makes XP/stat application idempotent per match.
    settledMatchIds: { type: [mongoose.Schema.Types.ObjectId], default: [], select: false },
  },
  { timestamps: true },
);

// Leaderboard ordering index (with _id as a stable tie-break).
userSchema.index({ xp: -1, 'stats.wins': -1, createdAt: 1, _id: 1 });

/**
 * Public representation. `position` can be injected by the caller (leaderboard position).
 * `includePrivate` adds fields only the account owner may see.
 * @param {{includeEmail?: boolean, includePrivate?: boolean, position?: number|null}} opts
 */
userSchema.methods.toPublic = function toPublic(opts = {}) {
  const info = rankInfo(this.xp);
  const stats = this.stats ? (this.stats.toObject ? this.stats.toObject() : this.stats) : {};
  const out = {
    id: this._id.toString(),
    username: this.username,
    role: this.role,
    xp: this.xp,
    rank: {
      tier: info.tier,
      position: opts.position ?? null,
      nextTier: info.nextTier,
      nextTierXp: info.nextTierXp,
    },
    badges: (this.badges || []).map(presentBadge),
    stats: {
      matchesPlayed: stats.matchesPlayed || 0,
      wins: stats.wins || 0,
      losses: stats.losses || 0,
      draws: stats.draws || 0,
      correctAnswers: stats.correctAnswers || 0,
      questionsAnswered: stats.questionsAnswered || 0,
      currentWinStreak: stats.currentWinStreak || 0,
      bestWinStreak: stats.bestWinStreak || 0,
      dailyStreak: stats.dailyStreak || 0,
      lastPlayedAt: stats.lastPlayedAt ? new Date(stats.lastPlayedAt).getTime() : null,
    },
    createdAt: this.createdAt ? this.createdAt.getTime() : null,
  };
  if (opts.includeEmail) out.email = this.email;
  if (opts.includePrivate) out.onboardingPending = Boolean(this.onboardingPending);
  return out;
};

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
