'use strict';

const mongoose = require('mongoose');

// 'throw' turns a typo in a query filter into an error instead of a silent match-all.
mongoose.set('strictQuery', 'throw');

async function connectDb(uri, logger) {
  if (mongoose.connection.readyState === 1) return mongoose.connection;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  // Make sure every model's indexes exist before the first request (unique constraints!).
  require('../models'); // eslint-disable-line global-require
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  if (logger) {
    mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
    mongoose.connection.on('reconnected', () => logger.info('MongoDB reconnected'));
  }
  return mongoose.connection;
}

async function disconnectDb() {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
}

const dbState = () => (mongoose.connection.readyState === 1 ? 'connected' : 'disconnected');

module.exports = { connectDb, disconnectDb, dbState };
