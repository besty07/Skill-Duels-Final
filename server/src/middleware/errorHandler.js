'use strict';

const mongoose = require('mongoose');
const { AppError } = require('../utils/errors');

// eslint-disable-next-line no-unused-vars
function createErrorHandler(logger) {
  return (err, req, res, _next) => {
    if (err instanceof AppError) {
      return res.status(err.status).json(err.toJSON());
    }
    if (err instanceof mongoose.Error.ValidationError) {
      const details = {};
      for (const [k, v] of Object.entries(err.errors)) details[k] = v.message;
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid data', details } });
    }
    if (err instanceof mongoose.Error.CastError) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: `Invalid ${err.path}` } });
    }
    if (err && err.code === 11000) {
      return res.status(409).json({ error: { code: 'CONFLICT', message: 'Duplicate value', details: err.keyValue } });
    }
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Malformed JSON body' } });
    }
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'VALIDATION_ERROR', message: 'Request body too large' } });
    }
    logger.error('Unhandled error', err);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' } });
  };
}

const notFoundHandler = (req, res) =>
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.originalUrl.split("?")[0]}` } });

module.exports = { createErrorHandler, notFoundHandler };
