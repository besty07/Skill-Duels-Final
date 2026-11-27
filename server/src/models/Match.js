'use strict';

const mongoose = require('mongoose');

// Snapshot of a question at match creation time (edits do not affect running matches).
const matchQuestionSchema = new mongoose.Schema(
  {
    questionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Question' },
    text: String,
    options: [String],
    correctIndex: { type: Number, select: false },
    difficulty: String,
    explanation: String,
    timeLimitMs: Number,
  },
  { _id: false },
);

const answerSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, required: true },
    questionIndex: { type: Number, required: true },
    optionIndex: { type: Number, required: true },
    correct: { type: Boolean, required: true },
    points: { type: Number, required: true },
    timeMs: { type: Number, required: true },
    answeredAt: { type: Date, required: true },
  },
  { _id: false },
);

const playerSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    username: { type: String, required: true },
    xpBefore: { type: Number, default: 0 },
    score: { type: Number, default: 0 },
    correctCount: { type: Number, default: 0 },
    // Filled in at finalisation
    outcome: { type: String, enum: ['win', 'loss', 'draw', null], default: null },
    xpEarned: { type: Number, default: 0 },
    xpAfter: { type: Number, default: null },
    tierBefore: { type: String, default: null },
    tierAfter: { type: String, default: null },
    xpBreakdown: { type: [{ key: String, label: String, xp: Number, _id: false }], default: [] },
    newBadges: { type: [String], default: [] },
    streakAfter: { win: { type: Number, default: null }, daily: { type: Number, default: null } },
    answeredCount: { type: Number, default: 0 },
    participated: { type: Boolean, default: false },
  },
  { _id: false },
);

const matchSchema = new mongoose.Schema(
  {
    status: { type: String, enum: ['active', 'finalizing', 'finished', 'abandoned'], default: 'active' }, // covered by { status, finishedAt }
    mode: { type: String, enum: ['queue', 'room'], default: 'queue' },
    categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },
    categoryName: { type: String, required: true },
    questions: { type: [matchQuestionSchema], default: [] },
    players: { type: [playerSchema], default: [] },
    playerIds: { type: [mongoose.Schema.Types.ObjectId] },
    answers: { type: [answerSchema], default: [] },
    winnerId: { type: mongoose.Schema.Types.ObjectId, default: null },
    forfeiterId: { type: mongoose.Schema.Types.ObjectId, default: null },
    draw: { type: Boolean, default: false },
    endReason: { type: String, enum: ['completed', 'forfeit', 'abandoned', null], default: null },
    startedAt: { type: Date, default: Date.now },
    finishedAt: { type: Date, default: null },
    weekKey: { type: String, default: null },
  },
  { timestamps: true },
);

// History listing: newest finished first per player.
matchSchema.index({ playerIds: 1, finishedAt: -1 });
matchSchema.index({ status: 1, finishedAt: -1 });
// Database-level guarantee of "one active match per user" (multikey unique + partial filter).
matchSchema.index({ playerIds: 1 }, { name: 'one_active_match_per_user', unique: true, partialFilterExpression: { status: 'active' } });

matchSchema.methods.toSummary = function toSummary() {
  return {
    id: this._id.toString(),
    status: this.status === 'finalizing' ? 'active' : this.status,
    mode: this.mode,
    category: { id: this.categoryId.toString(), name: this.categoryName },
    questionCount: this.questions.length,
    players: this.players.map((p) => ({
      userId: p.userId.toString(),
      username: p.username,
      score: p.score,
      correctCount: p.correctCount,
      outcome: p.outcome,
      xpEarned: p.xpEarned,
    })),
    winnerId: this.winnerId ? this.winnerId.toString() : null,
    draw: this.draw,
    endReason: this.endReason,
    startedAt: this.startedAt ? this.startedAt.getTime() : null,
    finishedAt: this.finishedAt ? this.finishedAt.getTime() : null,
  };
};

// Full detail incl. review (only call for finished matches to avoid answer leaks).
matchSchema.methods.toReview = function toReview() {
  const byQuestion = new Map();
  for (const a of this.answers) {
    if (!byQuestion.has(a.questionIndex)) byQuestion.set(a.questionIndex, {});
    byQuestion.get(a.questionIndex)[a.userId.toString()] = {
      optionIndex: a.optionIndex,
      correct: a.correct,
      points: a.points,
      timeMs: a.timeMs,
    };
  }
  return this.questions.map((q, index) => ({
    index,
    text: q.text,
    options: [...q.options],
    correctIndex: q.correctIndex,
    explanation: q.explanation || '',
    difficulty: q.difficulty,
    answers: byQuestion.get(index) || {},
  }));
};

module.exports = mongoose.models.Match || mongoose.model('Match', matchSchema);
