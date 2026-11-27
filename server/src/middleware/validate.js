'use strict';

const mongoose = require('mongoose');
const { badRequest } = require('../utils/errors');

const isObjectId = (v) => typeof v === 'string' && mongoose.Types.ObjectId.isValid(v) && /^[a-f\d]{24}$/i.test(v);

// Validates `req.params[name]` is a well-formed ObjectId.
const validateObjectIdParam = (name = 'id') => (req, _res, next) => {
  if (!isObjectId(req.params[name])) return next(badRequest(`Invalid ${name}`, { [name]: 'Must be a valid id' }));
  return next();
};

module.exports = { isObjectId, validateObjectIdParam };
