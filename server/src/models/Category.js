'use strict';

const mongoose = require('mongoose');

const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    slug: { type: String, required: true, unique: true },
    description: { type: String, default: '', trim: true, maxlength: 300 },
    icon: { type: String, default: '🧠', maxlength: 8 },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true },
);

const slugify = (name) =>
  String(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'category';

categorySchema.statics.slugify = slugify;

categorySchema.methods.toPublic = function toPublic(questionCount = undefined) {
  return {
    id: this._id.toString(),
    name: this.name,
    slug: this.slug,
    description: this.description,
    icon: this.icon,
    questionCount: questionCount ?? this._questionCount ?? 0,
    isActive: this.isActive,
    createdAt: this.createdAt ? this.createdAt.getTime() : null,
    updatedAt: this.updatedAt ? this.updatedAt.getTime() : null,
  };
};

module.exports = mongoose.models.Category || mongoose.model('Category', categorySchema);
