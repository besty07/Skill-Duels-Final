'use strict';

const mongoose = require('mongoose');

// Aggregated per-user XP per ISO week; updated atomically when a match is finalised.
const weeklyScoreSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    weekKey: { type: String, required: true },
    xpEarned: { type: Number, default: 0 },
    matchesPlayed: { type: Number, default: 0 },
    wins: { type: Number, default: 0 },
    settledMatchIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
  },
  { timestamps: true },
);

weeklyScoreSchema.index({ userId: 1, weekKey: 1 }, { unique: true });
weeklyScoreSchema.index({ weekKey: 1, xpEarned: -1, wins: -1, updatedAt: 1, userId: 1 });

module.exports = mongoose.models.WeeklyScore || mongoose.model('WeeklyScore', weeklyScoreSchema);
