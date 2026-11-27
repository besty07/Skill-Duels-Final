'use strict';

const express = require('express');
const { Category } = require('../models');
const { asyncHandler } = require('../utils/asyncHandler');
const { notFound } = require('../utils/errors');
const { validateObjectIdParam } = require('../middleware/validate');
const { questionService } = require('../services/questionService');

function categoriesRouter() {
  const router = express.Router();

  router.get(
    '/',
    asyncHandler(async (_req, res) => {
      const categories = await Category.find({ isActive: true }).sort({ name: 1 });
      const counts = await questionService.activeCountsByCategory();
      res.json({ categories: categories.map((c) => c.toPublic(counts.get(c._id.toString()) || 0)) });
    }),
  );

  router.get(
    '/:id',
    validateObjectIdParam('id'),
    asyncHandler(async (req, res) => {
      const category = await Category.findOne({ _id: req.params.id, isActive: true });
      if (!category) throw notFound('Category not found');
      const count = await questionService.activeCount(category._id);
      res.json({ category: category.toPublic(count) });
    }),
  );

  return router;
}

module.exports = { categoriesRouter };
