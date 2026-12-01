'use strict';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { User } = require('../models');
const { badRequest, unauthorized, conflict } = require('../utils/errors');

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// bcrypt ignores everything past this many bytes.
const MAX_PASSWORD_BYTES = 72;

const JWT_ISSUER = 'skillduels';
// Used to equalise login timing when the account does not exist (SEC-13).
const DUMMY_HASH = bcrypt.hashSync('timing-equaliser-password', 4);

function createAuthService(config) {
  const signToken = (user) =>
    jwt.sign({ sub: user._id.toString(), role: user.role, tv: user.tokenVersion || 0 }, config.jwtSecret, {
      algorithm: 'HS256',
      expiresIn: config.jwtExpiresIn,
      issuer: JWT_ISSUER,
    });

  const verifyToken = (token) => {
    try {
      return jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'], issuer: JWT_ISSUER });
    } catch {
      return null;
    }
  };

  const validateRegistration = ({ username, email, password }) => {
    const details = {};
    if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
      details.username = 'Username must be 3-20 characters: letters, numbers, underscore';
    }
    if (typeof email !== 'string' || !EMAIL_RE.test(email) || email.length > 120) {
      details.email = 'A valid email is required';
    }
    if (typeof password !== 'string' || password.length < 8) {
      details.password = 'Password must be at least 8 characters';
    } else if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
      details.password = 'Password is too long (72 bytes at most)';
    }
    if (Object.keys(details).length) throw badRequest('Invalid registration details', details);
  };

  /** Internal: create an account with an explicit role (seed / bootstrap only). */
  async function createUser({ username, email, password, role = 'player', onboardingPending = false }) {
    validateRegistration({ username, email, password });
    const emailLower = email.trim().toLowerCase();
    const usernameLower = username.toLowerCase();

    const existing = await User.findOne({ $or: [{ email: emailLower }, { usernameLower }] }).lean();
    if (existing) {
      const details = {};
      if (existing.email === emailLower) details.email = 'Email already registered';
      if (existing.usernameLower === usernameLower) details.username = 'Username already taken';
      throw conflict('Account already exists', details);
    }

    const passwordHash = await bcrypt.hash(password, config.isTest ? 4 : 10);
    try {
      const user = await User.create({ username, usernameLower, email: emailLower, passwordHash, role, onboardingPending });
      return { user, token: signToken(user) };
    } catch (err) {
      if (err && err.code === 11000) {
        const field = Object.keys(err.keyPattern || {})[0] || 'email';
        throw conflict('Account already exists', { [field === 'usernameLower' ? 'username' : field]: 'Already in use' });
      }
      throw err;
    }
  }

  /** Public registration: the role is always `player`, whatever the caller passes. */
  const register = ({ username, email, password }) => createUser({ username, email, password, role: 'player', onboardingPending: true });

  async function login({ email, password }) {
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
      throw badRequest('Email and password are required', {
        ...(email ? {} : { email: 'Required' }),
        ...(password ? {} : { password: 'Required' }),
      });
    }
    const identifier = email.trim().toLowerCase();
    const user = await User.findOne({ $or: [{ email: identifier }, { usernameLower: identifier }] }).select('+passwordHash');
    const ok = await bcrypt.compare(password, user ? user.passwordHash : DUMMY_HASH);
    if (!user || !ok) throw unauthorized('Invalid email or password');
    return { user, token: signToken(user) };
  }

  async function authenticateToken(token) {
    const payload = token ? verifyToken(token) : null;
    if (!payload || !payload.sub) return null;
    const user = await User.findById(payload.sub);
    // Tokens issued before versioning carry no `tv` and count as version 0.
    if (!user || (payload.tv ?? 0) !== (user.tokenVersion || 0)) return null;
    return user;
  }

  /** Invalidate every token issued to this user so far. */
  async function revokeSessions(userId) {
    await User.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } });
  }

  return { register, createUser, login, signToken, verifyToken, authenticateToken, revokeSessions, validateRegistration };
}

module.exports = { createAuthService };
