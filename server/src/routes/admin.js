'use strict';

const express = require('express');
const { User, Category, Question, Match } = require('../models');
const { asyncHandler } = require('../utils/asyncHandler');
const { badRequest, notFound, conflict, forbidden } = require('../utils/errors');
const { parsePagination } = require('../utils/pagination');
const { validateObjectIdParam, isObjectId } = require('../middleware/validate');
const { questionService } = require('../services/questionService');

const str = (v) => (typeof v === 'string' ? v.trim() : undefined);

function validateCategoryBody(body, { partial = false } = {}) {
  const details = {};
  const out = {};
  if (body.name !== undefined) {
    const name = str(body.name);
    if (name === undefined || name.length < 2 || name.length > 60) details.name = 'Name must be a string of 2-60 characters';
    else out.name = name;
  } else if (!partial) details.name = 'Name is required';

  if (body.description !== undefined) {
    const d = str(body.description);
    if (d === undefined || d.length > 300) details.description = 'Description must be a string of at most 300 characters';
    else out.description = d;
  }
  if (body.icon !== undefined) {
    const icon = str(body.icon);
    if (icon === undefined || icon.length > 8) details.icon = 'Icon must be a short string';
    else out.icon = icon;
  }
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') details.isActive = 'Must be boolean';
    else out.isActive = body.isActive;
  }
  if (Object.keys(details).length) throw badRequest('Invalid category', details);
  return out;
}

function validateQuestionBody(body, { partial = false } = {}) {
  const details = {};
  const out = {};

  if (body.categoryId !== undefined || !partial) {
    if (!isObjectId(body.categoryId)) details.categoryId = 'A valid categoryId is required';
    else out.categoryId = body.categoryId;
  }
  if (body.text !== undefined || !partial) {
    const text = str(body.text);
    if (!text || text.length < 3 || text.length > 500) details.text = 'Question text must be 3-500 characters';
    else out.text = text;
  }
  if (body.options !== undefined || !partial) {
    const opts = Array.isArray(body.options) ? body.options.map((o) => (typeof o === 'string' ? o.trim() : '')) : null;
    if (!opts || opts.length < 2 || opts.length > 6 || opts.some((o) => !o || o.length > 200)) {
      details.options = 'Provide 2-6 non-empty options (max 200 chars each)';
    } else if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) {
      details.options = 'Options must be distinct';
    } else out.options = opts;
  }
  if (body.correctIndex !== undefined || !partial) {
    const ci = body.correctIndex;
    if (typeof ci !== 'number' || !Number.isInteger(ci) || ci < 0) details.correctIndex = 'correctIndex must be a non-negative integer';
    else out.correctIndex = ci;
  }
  if (body.difficulty !== undefined) {
    if (!Question.DIFFICULTIES.includes(body.difficulty)) details.difficulty = `Must be one of ${Question.DIFFICULTIES.join(', ')}`;
    else out.difficulty = body.difficulty;
  }
  if (body.explanation !== undefined) {
    const e = str(body.explanation);
    if (e === undefined || e.length > 500) details.explanation = 'Explanation must be at most 500 characters';
    else out.explanation = e;
  }
  if (body.timeLimitMs !== undefined) {
    const t = body.timeLimitMs;
    if (typeof t !== 'number' || !Number.isInteger(t) || t < 5000 || t > 60000) details.timeLimitMs = 'timeLimitMs must be an integer between 5000 and 60000';
    else out.timeLimitMs = t;
  }
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') details.isActive = 'Must be boolean';
    else out.isActive = body.isActive;
  }
  if (Object.keys(details).length) throw badRequest('Invalid question', details);
  return out;
}

function adminRouter({ runtime = {}, requireAuth, requireRole, logger = console }) {
  const router = express.Router();
  // Defence in depth: the router guards itself even if mounted without the app-level guards.
  if (requireAuth && requireRole) router.use(requireAuth, requireRole('admin'));

  // ---------- Categories ----------
  router.get(
    '/categories',
    asyncHandler(async (_req, res) => {
      const [categories, counts] = await Promise.all([
        Category.find().sort({ name: 1 }),
        questionService.activeCountsByCategory(),
      ]);
      res.json({ categories: categories.map((c) => c.toPublic(counts.get(c._id.toString()) || 0)) });
    }),
  );

  router.post(
    '/categories',
    asyncHandler(async (req, res) => {
      const data = validateCategoryBody(req.body || {});
      const slug = Category.slugify(data.name);
      const exists = await Category.findOne({ $or: [{ slug }, { name: new RegExp(`^${escapeRegex(data.name)}$`, 'i') }] });
      if (exists) throw conflict('A category with this name already exists', { name: 'Already exists' });
      const category = await Category.create({ ...data, slug });
      res.status(201).json({ category: category.toPublic(0) });
    }),
  );

  router.put(
    '/categories/:id',
    validateObjectIdParam('id'),
    asyncHandler(async (req, res) => {
      const data = validateCategoryBody(req.body || {}, { partial: true });
      const category = await Category.findById(req.params.id);
      if (!category) throw notFound('Category not found');
      if (data.name && data.name !== category.name) {
        const slug = Category.slugify(data.name);
        const clash = await Category.findOne({ _id: { $ne: category._id }, $or: [{ slug }, { name: new RegExp(`^${escapeRegex(data.name)}$`, 'i') }] });
        if (clash) throw conflict('A category with this name already exists', { name: 'Already exists' });
        category.slug = slug;
      }
      Object.assign(category, data);
      await category.save();
      res.json({ category: category.toPublic(await questionService.activeCount(category._id)) });
    }),
  );

  router.delete(
    '/categories/:id',
    validateObjectIdParam('id'),
    asyncHandler(async (req, res) => {
      const category = await Category.findById(req.params.id);
      if (!category) throw notFound('Category not found');
      const { deletedCount } = await Question.deleteMany({ categoryId: category._id });
      await category.deleteOne();
      res.json({ deleted: true, questionsDeleted: deletedCount });
    }),
  );

  // ---------- Questions ----------
  router.get(
    '/questions',
    asyncHandler(async (req, res) => {
      const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
      const filter = {};
      if (req.query.categoryId) {
        if (!isObjectId(req.query.categoryId)) throw badRequest('Invalid categoryId');
        filter.categoryId = req.query.categoryId;
      }
      if (req.query.difficulty) {
        if (!Question.DIFFICULTIES.includes(req.query.difficulty)) throw badRequest('Invalid difficulty');
        filter.difficulty = req.query.difficulty;
      }
      if (req.query.isActive !== undefined && req.query.isActive !== '') {
        filter.isActive = String(req.query.isActive) === 'true';
      }
      if (req.query.search) {
        filter.text = new RegExp(escapeRegex(String(req.query.search).slice(0, 100)), 'i');
      }
      const [questions, total] = await Promise.all([
        Question.find(filter).select('+correctIndex').sort({ createdAt: -1 }).skip(skip).limit(limit),
        Question.countDocuments(filter),
      ]);
      res.json({ questions: questions.map((q) => q.toAdmin()), page, limit, total });
    }),
  );

  router.get(
    '/questions/:id',
    validateObjectIdParam('id'),
    asyncHandler(async (req, res) => {
      const question = await Question.findById(req.params.id).select('+correctIndex');
      if (!question) throw notFound('Question not found');
      res.json({ question: question.toAdmin() });
    }),
  );

  const assertCategory = async (categoryId) => {
    const category = await Category.findById(categoryId);
    if (!category) throw badRequest('Unknown category', { categoryId: 'Category does not exist' });
    return category;
  };

  router.post(
    '/questions',
    asyncHandler(async (req, res) => {
      const data = validateQuestionBody(req.body || {});
      if (data.correctIndex >= data.options.length) throw badRequest('Invalid question', { correctIndex: 'Out of range' });
      await assertCategory(data.categoryId);
      const duplicate = await Question.findOne({ categoryId: data.categoryId, text: data.text }).select('_id').lean();
      if (duplicate) throw conflict('An identical question already exists in this category', { text: 'Duplicate question' });
      const question = await Question.create(data);
      res.status(201).json({ question: question.toAdmin() });
    }),
  );

  router.post(
    '/questions/bulk',
    asyncHandler(async (req, res) => {
      const list = Array.isArray(req.body?.questions) ? req.body.questions : null;
      if (!list || !list.length || list.length > 500) throw badRequest('Provide 1-500 questions', { questions: 'Array required' });
      const prepared = [];
      const errors = {};
      list.forEach((q, i) => {
        try {
          const data = validateQuestionBody(q || {});
          if (data.correctIndex >= data.options.length) throw badRequest('Invalid question', { correctIndex: 'Out of range' });
          prepared.push(data);
        } catch (err) {
          errors[i] = err.details || err.message;
        }
      });
      if (Object.keys(errors).length) throw badRequest('Some questions are invalid', errors);
      const categoryIds = [...new Set(prepared.map((q) => q.categoryId))];
      const found = await Category.find({ _id: { $in: categoryIds } }).select('_id').lean();
      if (found.length !== categoryIds.length) throw badRequest('Unknown category in bulk payload');
      const created = await Question.insertMany(prepared);
      res.status(201).json({ inserted: created.length, questions: created.map((q) => q.toAdmin()) });
    }),
  );

  router.put(
    '/questions/:id',
    validateObjectIdParam('id'),
    asyncHandler(async (req, res) => {
      const data = validateQuestionBody(req.body || {}, { partial: true });
      const question = await Question.findById(req.params.id).select('+correctIndex');
      if (!question) throw notFound('Question not found');
      if (data.categoryId) await assertCategory(data.categoryId);
      const options = data.options || question.options;
      const correctIndex = data.correctIndex ?? question.correctIndex;
      if (correctIndex >= options.length) throw badRequest('Invalid question', { correctIndex: 'Out of range' });
      Object.assign(question, data);
      await question.save();
      res.json({ question: question.toAdmin() });
    }),
  );

  router.delete(
    '/questions/:id',
    validateObjectIdParam('id'),
    asyncHandler(async (req, res) => {
      const result = await Question.deleteOne({ _id: req.params.id });
      if (!result.deletedCount) throw notFound('Question not found');
      res.json({ deleted: true });
    }),
  );

  // ---------- Users & stats ----------
  router.get(
    '/users',
    asyncHandler(async (req, res) => {
      const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
      const filter = {};
      if (req.query.search) {
        const re = new RegExp(escapeRegex(String(req.query.search).slice(0, 50)), 'i');
        filter.$or = [{ username: re }, { email: re }];
      }
      const [users, total] = await Promise.all([
        User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit),
        User.countDocuments(filter),
      ]);
      res.json({ users: users.map((u) => u.toPublic({ includeEmail: true })), page, limit, total });
    }),
  );

  router.patch(
    '/users/:id/role',
    validateObjectIdParam('id'),
    asyncHandler(async (req, res) => {
      const { role } = req.body || {};
      if (!['player', 'admin'].includes(role)) throw badRequest('Invalid role', { role: 'Must be player or admin' });
      if (req.params.id === req.user._id.toString() && role !== 'admin') throw forbidden('You cannot demote yourself');
      const user = await User.findByIdAndUpdate(req.params.id, { role }, { new: true });
      if (!user) throw notFound('User not found');
      logger.info(`role change: ${req.user.username} (${req.user._id}) set ${user.username} (${user._id}) to ${role}`);
      res.json({ user: user.toPublic({ includeEmail: true }) });
    }),
  );

  router.get(
    '/stats',
    asyncHandler(async (_req, res) => {
      const [users, categories, questions, active, finished] = await Promise.all([
        User.countDocuments(),
        Category.countDocuments(),
        Question.countDocuments(),
        Match.countDocuments({ status: { $in: ['active', 'finalizing'] } }),
        Match.countDocuments({ status: 'finished' }),
      ]);
      res.json({
        users,
        categories,
        questions,
        matches: {
          active,
          finished,
          inMemory: runtime.engine ? runtime.engine.activeCount() : 0,
          unsettled: runtime.engine ? runtime.engine.unsettledCount() : 0,
        },
        onlineUsers: runtime.presence ? runtime.presence.onlineCount() : 0,
        queueSize: runtime.matchmaking ? runtime.matchmaking.queueSize() : 0,
        openRooms: runtime.matchmaking ? runtime.matchmaking.roomCount() : 0,
      });
    }),
  );

  return router;
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

module.exports = { adminRouter, validateQuestionBody, validateCategoryBody };
