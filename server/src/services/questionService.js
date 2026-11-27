'use strict';

const mongoose = require('mongoose');
const { Question, Category } = require('../models');

const questionService = {
  async activeCountsByCategory() {
    const rows = await Question.aggregate([
      { $match: { isActive: true } },
      { $group: { _id: '$categoryId', count: { $sum: 1 } } },
    ]);
    return new Map(rows.map((r) => [r._id.toString(), r.count]));
  },

  activeCount(categoryId) {
    return Question.countDocuments({ categoryId, isActive: true });
  },

  /** Random sample of active questions from a category (uses $sample, read fresh every match). */
  async sample(categoryId, count) {
    const docs = await Question.aggregate([
      { $match: { categoryId: new mongoose.Types.ObjectId(String(categoryId)), isActive: true } },
      { $sample: { size: count } },
    ]);
    return docs;
  },

  /** Pick a random active category that has at least one active question. */
  async randomPlayableCategory() {
    const counts = await this.activeCountsByCategory();
    const categories = await Category.find({ isActive: true }).lean();
    const playable = categories.filter((c) => (counts.get(c._id.toString()) || 0) > 0);
    if (!playable.length) return null;
    return playable[Math.floor(Math.random() * playable.length)];
  },
};

module.exports = { questionService };
