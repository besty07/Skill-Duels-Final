'use strict';

// Fast match pacing for tests unless a test overrides via configOverrides.
process.env.NODE_ENV = 'test';
process.env.MATCH_COUNTDOWN_MS = process.env.MATCH_COUNTDOWN_MS || '300';
process.env.MATCH_REVEAL_MS = process.env.MATCH_REVEAL_MS || '600';
process.env.MATCH_QUESTION_MS = process.env.MATCH_QUESTION_MS || '15000';
process.env.MATCH_QUESTION_MS_CAP = process.env.MATCH_QUESTION_MS_CAP || '4000';
process.env.MATCH_QUESTION_COUNT = process.env.MATCH_QUESTION_COUNT || '3';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

jest.setTimeout(30000);
