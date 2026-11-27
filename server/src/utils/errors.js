'use strict';

class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }

  toJSON() {
    const error = { code: this.code, message: this.message };
    if (this.details !== undefined) error.details = this.details;
    return { error };
  }
}

const badRequest = (message = 'Invalid request', details) => new AppError(400, 'VALIDATION_ERROR', message, details);
const unauthorized = (message = 'Authentication required') => new AppError(401, 'UNAUTHORIZED', message);
const forbidden = (message = 'You are not allowed to do that') => new AppError(403, 'FORBIDDEN', message);
const notFound = (message = 'Resource not found') => new AppError(404, 'NOT_FOUND', message);
const conflict = (message = 'Conflict', details) => new AppError(409, 'CONFLICT', message, details);
const internal = (message = 'Unexpected server error') => new AppError(500, 'INTERNAL_ERROR', message);

module.exports = { AppError, badRequest, unauthorized, forbidden, notFound, conflict, internal };
