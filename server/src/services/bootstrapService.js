'use strict';

const bcrypt = require('bcryptjs');
const { User, Category } = require('../models');

/** Create or promote the admin account configured through ADMIN_EMAIL / ADMIN_PASSWORD. */
async function ensureAdmin(config, authService, logger) {
  const { email, password, username } = config.admin;
  if (!email || !password) return null;
  const emailLower = email.toLowerCase();
  const existing = await User.findOne({ email: emailLower }).select('+passwordHash');
  if (existing) {
    if (existing.role !== 'admin') {
      // Never silently promote an account that a player registered first.
      logger.warn(`ADMIN_EMAIL ${emailLower} belongs to an existing non-admin account; not promoting. Use PATCH /api/admin/users/:id/role from another admin.`);
      return null;
    }
    const same = await bcrypt.compare(password, existing.passwordHash);
    if (!same) {
      await User.updateOne({ _id: existing._id }, { $set: { passwordHash: await bcrypt.hash(password, 10) } });
      logger.info(`admin account ${emailLower} password updated from ADMIN_PASSWORD`);
    }
    return existing;
  }
  try {
    const { user } = await authService.createUser({ username, email: emailLower, password, role: 'admin' });
    logger.info(`admin account ${emailLower} created`);
    return user;
  } catch (err) {
    // `details` names the failing field and rule; it never contains the submitted values.
    logger.warn(`could not bootstrap admin: ${err.message}${err.details ? ` ${JSON.stringify(err.details)}` : ''}`);
    return null;
  }
}

/** True when the database has no categories yet (used by SEED_ON_START). */
const isDatabaseEmpty = async () => (await Category.estimatedDocumentCount()) === 0;

module.exports = { ensureAdmin, isDatabaseEmpty };
