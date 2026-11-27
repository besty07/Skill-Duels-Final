'use strict';

const mongoose = require('mongoose');

const DIFFICULTIES = ['easy', 'medium', 'hard'];

const questionSchema = new mongoose.Schema(
  {
    categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true }, // covered by compound indexes below
    text: { type: String, required: true, trim: true, maxlength: 500 },
    options: {
      type: [{ type: String, trim: true, maxlength: 200 }],
      validate: [(arr) => arr.length >= 2 && arr.length <= 6, 'Provide between 2 and 6 options'],
    },
    correctIndex: {
      type: Number,
      required: true,
      min: 0,
      select: false, // admin routes opt in with .select('+correctIndex'); players never see it

      validate: {
        validator(v) {
          return Number.isInteger(v) && (!Array.isArray(this.options) || v < this.options.length);
        },
        message: 'correctIndex must point at one of the options',
      },
    },
    difficulty: { type: String, enum: DIFFICULTIES, default: 'medium' },
    explanation: { type: String, default: '', trim: true, maxlength: 500 },
    timeLimitMs: { type: Number, default: 15000, min: 5000, max: 60000 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);

questionSchema.index({ categoryId: 1, isActive: 1 });
// Seed upserts and admin creates are keyed by (category, text); duplicates → 409.
questionSchema.index({ categoryId: 1, text: 1 }, { unique: true });

questionSchema.statics.DIFFICULTIES = DIFFICULTIES;

// Admin representation (includes the answer).
questionSchema.methods.toAdmin = function toAdmin() {
  return {
    id: this._id.toString(),
    categoryId: this.categoryId.toString(),
    text: this.text,
    options: [...this.options],
    correctIndex: this.correctIndex,
    difficulty: this.difficulty,
    explanation: this.explanation,
    timeLimitMs: this.timeLimitMs,
    isActive: this.isActive,
    createdAt: this.createdAt ? this.createdAt.getTime() : null,
    updatedAt: this.updatedAt ? this.updatedAt.getTime() : null,
  };
};

module.exports = mongoose.models.Question || mongoose.model('Question', questionSchema);
