/** Client-side mirrors of the server's validation rules (CONTRACT §2.2 / §1.4). */

export const USERNAME_PATTERN = /^[a-zA-Z0-9_]{3,20}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateUsername(value) {
  const v = value.trim();
  if (!v) return 'Choose a username.';
  if (v.length < 3 || v.length > 20) return 'Use 3–20 characters.';
  if (!USERNAME_PATTERN.test(v)) return 'Letters, numbers and underscores only.';
  return null;
}

export function validateEmail(value) {
  const v = value.trim();
  if (!v) return 'Enter your email.';
  if (!EMAIL_PATTERN.test(v)) return 'That does not look like an email address.';
  return null;
}

/** Login accepts either an email or a username in the same field. */
export function validateIdentifier(value) {
  const v = value.trim();
  if (!v) return 'Enter your email or username.';
  if (v.includes('@')) return validateEmail(v);
  return validateUsername(v);
}

export function validatePassword(value) {
  if (!value) return 'Enter a password.';
  if (value.length < 8) return 'Use at least 8 characters.';
  return null;
}

/** bcrypt ignores everything past this many bytes (mirrors the server). */
const MAX_PASSWORD_BYTES = 72;

/** Rules for choosing a password. Sign-in uses validatePassword, so older passwords still work. */
export function validateNewPassword(value) {
  const basic = validatePassword(value);
  if (basic) return basic;
  if (new TextEncoder().encode(value).length > MAX_PASSWORD_BYTES) return 'Password is too long (72 bytes at most).';
  return null;
}

export function validateConfirmPassword(password, confirm) {
  if (!confirm) return 'Repeat your password.';
  if (password !== confirm) return 'Passwords do not match.';
  return null;
}

export function validateCategory(values) {
  const errors = {};
  const name = values.name.trim();
  if (!name) errors.name = 'Give the category a name.';
  else if (name.length > 60) errors.name = 'Keep the name under 60 characters.';
  if (values.description.length > 240) errors.description = 'Keep the description under 240 characters.';
  return errors;
}

export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 6;
export const MIN_TIME_LIMIT_MS = 5000;
export const MAX_TIME_LIMIT_MS = 60000;

export function validateQuestion(values) {
  const errors = {};
  if (!values.categoryId) errors.categoryId = 'Pick a category.';
  if (!values.text.trim()) errors.text = 'Write the question.';
  else if (values.text.trim().length < 5) errors.text = 'The question is too short.';

  const trimmed = values.options.map((o) => o.trim());
  if (trimmed.length < MIN_OPTIONS || trimmed.length > MAX_OPTIONS) {
    errors.options = `Provide between ${MIN_OPTIONS} and ${MAX_OPTIONS} options.`;
  }
  const optionErrors = trimmed.map((o, i, all) => {
    if (!o) return 'Option cannot be empty.';
    if (all.findIndex((x) => x.toLowerCase() === o.toLowerCase()) !== i) return 'Duplicate option.';
    return null;
  });
  if (optionErrors.some(Boolean)) errors.optionErrors = optionErrors;

  if (!Number.isInteger(values.correctIndex) || values.correctIndex < 0 || values.correctIndex >= trimmed.length) {
    errors.correctIndex = 'Mark which option is correct.';
  }
  if (
    !Number.isFinite(values.timeLimitMs) ||
    values.timeLimitMs < MIN_TIME_LIMIT_MS ||
    values.timeLimitMs > MAX_TIME_LIMIT_MS
  ) {
    errors.timeLimitMs = 'Time limit must be between 5 and 60 seconds.';
  }
  return errors;
}

export function hasErrors(errors) {
  return Object.values(errors).some((v) => (Array.isArray(v) ? v.some(Boolean) : Boolean(v)));
}

/**
 * Move focus to the first control flagged `aria-invalid` inside a form, after
 * React has rendered the error state. Browser-only; safe to call anywhere.
 */
export function focusFirstInvalid(form) {
  if (!form || typeof window === 'undefined') return;
  window.setTimeout(() => {
    form.querySelector('[aria-invalid="true"]')?.focus();
  }, 0);
}
