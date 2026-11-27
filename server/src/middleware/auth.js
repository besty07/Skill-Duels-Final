'use strict';

const { unauthorized, forbidden } = require('../utils/errors');

const extractBearer = (req) => {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme && scheme.toLowerCase() === 'bearer' && token) return token.trim();
  return null;
};

function createAuthMiddleware(authService) {
  const requireAuth = async (req, _res, next) => {
    try {
      const token = extractBearer(req);
      if (!token) return next(unauthorized('Missing bearer token'));
      const user = await authService.authenticateToken(token);
      if (!user) return next(unauthorized('Invalid or expired token'));
      req.user = user;
      return next();
    } catch (err) {
      return next(err);
    }
  };

  const requireRole = (...roles) => (req, _res, next) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden('Admin access required'));
    return next();
  };

  return { requireAuth, requireRole };
}

module.exports = { createAuthMiddleware, extractBearer };
