/**
 * Unit tests for src/lib/validation.js — form validation rules (FR-01, FR-09, NFR-05).
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_OPTIONS,
  MAX_TIME_LIMIT_MS,
  MIN_OPTIONS,
  MIN_TIME_LIMIT_MS,
  USERNAME_PATTERN,
  hasErrors,
  validateCategory,
  validateConfirmPassword,
  validateEmail,
  validateIdentifier,
  validateNewPassword,
  validatePassword,
  validateQuestion,
  validateUsername,
} from '@/lib/validation';

describe('validateUsername', () => {
  it('accepts 3–20 chars of letters, digits and underscores', () => {
    expect(validateUsername('abc')).toBeNull();
    expect(validateUsername('player_1')).toBeNull();
    expect(validateUsername('A'.repeat(20))).toBeNull();
    expect(validateUsername('  padded  ')).toBeNull(); // trimmed before checking
  });

  it('rejects empty / whitespace', () => {
    expect(validateUsername('')).toBe('Choose a username.');
    expect(validateUsername('   ')).toBe('Choose a username.');
  });

  it('rejects wrong length', () => {
    expect(validateUsername('ab')).toBe('Use 3–20 characters.');
    expect(validateUsername('A'.repeat(21))).toBe('Use 3–20 characters.');
  });

  it('rejects disallowed characters', () => {
    expect(validateUsername('bad name')).toBe('Letters, numbers and underscores only.');
    expect(validateUsername('bad-name')).toBe('Letters, numbers and underscores only.');
    expect(validateUsername('bad.name')).toBe('Letters, numbers and underscores only.');
    expect(validateUsername('émile')).toBe('Letters, numbers and underscores only.');
  });

  it('exports the pattern used by the server contract', () => {
    expect(USERNAME_PATTERN.test('ok_user9')).toBe(true);
    expect(USERNAME_PATTERN.test('no spaces')).toBe(false);
  });
});

describe('validateEmail', () => {
  it('accepts well-formed addresses', () => {
    expect(validateEmail('a@b.co')).toBeNull();
    expect(validateEmail('first.last+tag@example.org')).toBeNull();
    expect(validateEmail('  a@b.co  ')).toBeNull();
  });

  it('rejects empty', () => {
    expect(validateEmail('')).toBe('Enter your email.');
    expect(validateEmail('   ')).toBe('Enter your email.');
  });

  it('rejects malformed addresses', () => {
    const msg = 'That does not look like an email address.';
    expect(validateEmail('plain')).toBe(msg);
    expect(validateEmail('missing@tld')).toBe(msg);
    expect(validateEmail('@nodomain.com')).toBe(msg);
    expect(validateEmail('two@@at.com')).toBe(msg);
    expect(validateEmail('has space@x.com')).toBe(msg);
  });
});

describe('validateIdentifier (login field accepts email OR username)', () => {
  it('requires a value', () => {
    expect(validateIdentifier('')).toBe('Enter your email or username.');
  });

  it('routes values containing @ through email rules', () => {
    expect(validateIdentifier('a@b.co')).toBeNull();
    expect(validateIdentifier('bad@')).toBe('That does not look like an email address.');
  });

  it('routes other values through username rules', () => {
    expect(validateIdentifier('player_1')).toBeNull();
    expect(validateIdentifier('ab')).toBe('Use 3–20 characters.');
  });
});

describe('validatePassword', () => {
  it('requires at least 8 characters', () => {
    expect(validatePassword('')).toBe('Enter a password.');
    expect(validatePassword('1234567')).toBe('Use at least 8 characters.');
    expect(validatePassword('12345678')).toBeNull();
  });

  it('does not trim (spaces are legitimate password characters)', () => {
    expect(validatePassword('       ')).toBe('Use at least 8 characters.');
    expect(validatePassword('        ')).toBeNull();
  });
});

describe('validateConfirmPassword', () => {
  it('requires the confirmation and an exact match', () => {
    expect(validateConfirmPassword('secret123', '')).toBe('Repeat your password.');
    expect(validateConfirmPassword('secret123', 'secret124')).toBe('Passwords do not match.');
    expect(validateConfirmPassword('secret123', 'Secret123')).toBe('Passwords do not match.');
    expect(validateConfirmPassword('secret123', 'secret123')).toBeNull();
  });
});

describe('validateCategory', () => {
  const base = { name: 'Logic', description: '', icon: '', isActive: true };

  it('passes a minimal valid category', () => {
    expect(validateCategory(base)).toEqual({});
  });

  it('requires a name (after trimming)', () => {
    expect(validateCategory({ ...base, name: '  ' })).toEqual({ name: 'Give the category a name.' });
  });

  it('enforces length limits', () => {
    expect(validateCategory({ ...base, name: 'x'.repeat(61) })).toEqual({ name: 'Keep the name under 60 characters.' });
    expect(validateCategory({ ...base, name: 'x'.repeat(60) })).toEqual({});
    expect(validateCategory({ ...base, description: 'd'.repeat(241) })).toEqual({
      description: 'Keep the description under 240 characters.',
    });
    expect(validateCategory({ ...base, description: 'd'.repeat(240) })).toEqual({});
  });

  it('reports multiple errors at once', () => {
    const errs = validateCategory({ ...base, name: '', description: 'd'.repeat(300) });
    expect(Object.keys(errs).sort()).toEqual(['description', 'name']);
  });
});

describe('validateQuestion', () => {
  const valid = {
    categoryId: 'cat1',
    text: 'What is 2 + 2?',
    options: ['3', '4', '5', '6'],
    correctIndex: 1,
    difficulty: 'easy',
    explanation: '',
    timeLimitMs: 15_000,
    isActive: true,
  };

  it('passes a valid question', () => {
    expect(validateQuestion(valid)).toEqual({});
    expect(hasErrors(validateQuestion(valid))).toBe(false);
  });

  it('requires a category', () => {
    expect(validateQuestion({ ...valid, categoryId: '' }).categoryId).toBe('Pick a category.');
  });

  it('requires question text of at least 5 chars', () => {
    expect(validateQuestion({ ...valid, text: '   ' }).text).toBe('Write the question.');
    expect(validateQuestion({ ...valid, text: 'abcd' }).text).toBe('The question is too short.');
    expect(validateQuestion({ ...valid, text: 'abcde' }).text).toBeUndefined();
  });

  it(`requires between ${MIN_OPTIONS} and ${MAX_OPTIONS} options`, () => {
    expect(MIN_OPTIONS).toBe(2);
    expect(MAX_OPTIONS).toBe(6);
    expect(validateQuestion({ ...valid, options: ['only'], correctIndex: 0 }).options).toMatch(/between 2 and 6/);
    expect(validateQuestion({ ...valid, options: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }).options).toMatch(/between 2 and 6/);
    expect(validateQuestion({ ...valid, options: ['a', 'b'], correctIndex: 0 }).options).toBeUndefined();
  });

  it('flags empty and duplicate options per index (case-insensitive)', () => {
    const errs = validateQuestion({ ...valid, options: ['Paris', ' ', 'paris', 'Rome'] });
    expect(errs.optionErrors).toEqual([null, 'Option cannot be empty.', 'Duplicate option.', null]);
    expect(hasErrors(errs)).toBe(true);
  });

  it('does not emit optionErrors when all options are fine', () => {
    expect(validateQuestion(valid).optionErrors).toBeUndefined();
  });

  it('requires correctIndex to point at an existing option', () => {
    const msg = 'Mark which option is correct.';
    expect(validateQuestion({ ...valid, correctIndex: -1 }).correctIndex).toBe(msg);
    expect(validateQuestion({ ...valid, correctIndex: 4 }).correctIndex).toBe(msg);
    expect(validateQuestion({ ...valid, correctIndex: 1.5 }).correctIndex).toBe(msg);
    expect(validateQuestion({ ...valid, correctIndex: Number.NaN }).correctIndex).toBe(msg);
    expect(validateQuestion({ ...valid, correctIndex: 3 }).correctIndex).toBeUndefined();
  });

  it(`enforces the ${MIN_TIME_LIMIT_MS / 1000}–${MAX_TIME_LIMIT_MS / 1000}s time limit (FR-04)`, () => {
    const msg = 'Time limit must be between 5 and 60 seconds.';
    expect(validateQuestion({ ...valid, timeLimitMs: 4_999 }).timeLimitMs).toBe(msg);
    expect(validateQuestion({ ...valid, timeLimitMs: 60_001 }).timeLimitMs).toBe(msg);
    expect(validateQuestion({ ...valid, timeLimitMs: Number.NaN }).timeLimitMs).toBe(msg);
    expect(validateQuestion({ ...valid, timeLimitMs: MIN_TIME_LIMIT_MS }).timeLimitMs).toBeUndefined();
    expect(validateQuestion({ ...valid, timeLimitMs: MAX_TIME_LIMIT_MS }).timeLimitMs).toBeUndefined();
  });
});

describe('hasErrors', () => {
  it('is false for empty / all-null error maps', () => {
    expect(hasErrors({})).toBe(false);
    expect(hasErrors({ a: undefined, b: null, c: '' })).toBe(false);
    expect(hasErrors({ optionErrors: [null, null] })).toBe(false);
  });

  it('is true when any scalar or array entry is truthy', () => {
    expect(hasErrors({ a: 'bad' })).toBe(true);
    expect(hasErrors({ optionErrors: [null, 'Duplicate option.'] })).toBe(true);
  });
});

describe('validateNewPassword (72-byte limit at sign-up)', () => {
  it('accepts exactly 72 bytes', () => {
    expect(validateNewPassword('a'.repeat(72))).toBeNull();
  });

  it('rejects more than 72 bytes, counting multi-byte characters', () => {
    expect(validateNewPassword('a'.repeat(73))).toBe('Password is too long (72 bytes at most).');
    expect(validateNewPassword('é'.repeat(37))).toBe('Password is too long (72 bytes at most).');
  });

  it('keeps the minimum length rule', () => {
    expect(validateNewPassword('short')).toBe('Use at least 8 characters.');
  });

  it('does not limit sign-in', () => {
    expect(validatePassword('a'.repeat(100))).toBeNull();
  });
});
