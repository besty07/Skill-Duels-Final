'use strict';

/**
 * Shared test harness.
 *
 *   const { startTestServer } = require('../setup/testServer');
 *   let t; beforeAll(async () => { t = await startTestServer(); }); afterAll(() => t.stop());
 *   const { api, url, registerUser, createAdmin, connectSocket, seedCategory } = t;
 *
 * Boots mongodb-memory-server (or MONGO_URI_TEST) and a real HTTP + Socket.IO server on an
 * ephemeral port. `MATCH_*` env vars are shortened in jest.setup.js.
 */

const { MongoMemoryServer } = require('mongodb-memory-server');
const supertest = require('supertest');
const { io: ioClient } = require('socket.io-client');
const mongoose = require('mongoose');
const { createServer } = require('../../src/server');
const { User, Category, Question } = require('../../src/models');

let mongod = null;

async function startTestServer({ configOverrides = {} } = {}) {
  let mongoUri = process.env.MONGO_URI_TEST;
  if (!mongoUri) {
    // Generous launch timeout: CI boxes and shared sandboxes can be slow to start mongod.
    mongod = mongod || (await MongoMemoryServer.create({ instance: { launchTimeout: 60000 } }));
    mongoUri = mongod.getUri();
  }

  const server = await createServer({ configOverrides: { NODE_ENV: 'test', MONGO_URI: mongoUri, ...configOverrides } });
  const port = await server.listen(0);
  const url = `http://127.0.0.1:${port}`;
  const api = supertest(url);

  let userCounter = 0;
  async function registerUser(overrides = {}) {
    userCounter += 1;
    const body = {
      username: `user${userCounter}_${Math.random().toString(36).slice(2, 7)}`,
      email: `user${userCounter}_${Math.random().toString(36).slice(2, 7)}@test.local`,
      password: 'Password123!',
      ...overrides,
    };
    const res = await api.post('/api/auth/register').send(body);
    if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
    return { ...body, token: res.body.token, user: res.body.user, id: res.body.user.id, auth: { Authorization: `Bearer ${res.body.token}` } };
  }

  async function createAdmin(overrides = {}) {
    const u = await registerUser(overrides);
    await User.updateOne({ _id: u.id }, { $set: { role: 'admin' } });
    const res = await api.post('/api/auth/login').send({ email: u.email, password: u.password });
    return { ...u, token: res.body.token, user: res.body.user, auth: { Authorization: `Bearer ${res.body.token}` } };
  }

  async function seedCategory({ name = `Cat ${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, questions = 5, timeLimitMs } = {}) {
    const category = await Category.create({ name, slug: Category.slugify(name), description: 'test' });
    const docs = [];
    for (let i = 0; i < questions; i += 1) {
      docs.push({
        categoryId: category._id,
        text: `${name} question ${i + 1}: which option is correct?`,
        options: ['Option A', 'Option B', 'Option C', 'Option D'],
        correctIndex: i % 4,
        difficulty: 'easy',
        explanation: `Option ${'ABCD'[i % 4]} is correct`,
        timeLimitMs: timeLimitMs || 15000,
      });
    }
    const created = await Question.insertMany(docs);
    return { category, questions: created, id: category._id.toString() };
  }

  const sockets = new Set();
  function connectSocket(token, opts = {}) {
    const socket = ioClient(url, { auth: { token }, transports: ['websocket'], forceNew: true, reconnection: false, ...opts });
    sockets.add(socket);
    // Record everything so tests can inspect events that fired before a listener was attached
    // (e.g. `session:ready` / `match:state` sent immediately on connect).
    socket.recorded = [];
    socket.onAny((event, payload) => socket.recorded.push({ event, payload, at: Date.now() }));
    socket.sessionReady = new Promise((resolve) => socket.once('session:ready', resolve));
    return new Promise((resolve, reject) => {
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', (err) => reject(err));
    });
  }

  const emitAck = (socket, event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, resolve));

  const waitFor = (socket, event, predicate = () => true, timeoutMs = 10000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.off(event, handler);
        reject(new Error(`timeout waiting for ${event}`));
      }, timeoutMs);
      function handler(payload) {
        if (predicate(payload)) {
          clearTimeout(timer);
          socket.off(event, handler);
          resolve(payload);
        }
      }
      socket.on(event, handler);
    });

  // Like waitFor, but resolves immediately if a matching event was already recorded.
  const waitForAny = (socket, event, predicate = () => true, timeoutMs = 10000) => {
    const hit = (socket.recorded || []).find((r) => r.event === event && predicate(r.payload));
    if (hit) return Promise.resolve(hit.payload);
    return waitFor(socket, event, predicate, timeoutMs);
  };

  async function clearDatabase() {
    const collections = await mongoose.connection.db.collections();
    await Promise.all(collections.map((c) => c.deleteMany({})));
  }

  async function stop() {
    for (const s of sockets) {
      try {
        s.disconnect();
      } catch {
        /* ignore */
      }
    }
    sockets.clear();
    await server.close({ disconnect: true });
    if (mongod) {
      await mongod.stop();
      mongod = null;
    }
  }

  return { server, url, api, port, registerUser, createAdmin, seedCategory, connectSocket, emitAck, waitFor, waitForAny, clearDatabase, stop };
}

module.exports = { startTestServer };
