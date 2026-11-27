'use strict';

const { pointsFor, decideOutcome, xpBreakdownFor } = require('../src/game/scoring');
const { tierForXp, rankInfo } = require('../src/services/rankService');
const { evaluateBadges } = require('../src/services/badgeService');
const { weekBounds, dayDiff } = require('../src/utils/time');

describe('scoring rules', () => {
  test('points scale with remaining time and are 0 when wrong', () => {
    expect(pointsFor({ correct: false, timeMs: 0, timeLimitMs: 15000 })).toBe(0);
    expect(pointsFor({ correct: true, timeMs: 0, timeLimitMs: 15000 })).toBe(150);
    expect(pointsFor({ correct: true, timeMs: 7500, timeLimitMs: 15000 })).toBe(125);
    expect(pointsFor({ correct: true, timeMs: 15000, timeLimitMs: 15000 })).toBe(100);
    expect(pointsFor({ correct: true, timeMs: 99999, timeLimitMs: 15000 })).toBe(100);
  });

  test('outcome: higher score wins, equal is a draw, forfeiter always loses', () => {
    const p = [{ userId: 'a', score: 10 }, { userId: 'b', score: 20 }];
    expect(decideOutcome(p)).toMatchObject({ winnerId: 'b', draw: false, outcomes: { a: 'loss', b: 'win' } });
    expect(decideOutcome([{ userId: 'a', score: 5 }, { userId: 'b', score: 5 }])).toMatchObject({ winnerId: null, draw: true });
    expect(decideOutcome(p, { forfeiterId: 'b' })).toMatchObject({ winnerId: 'a', outcomes: { a: 'win', b: 'loss' } });
  });

  test('xp breakdown', () => {
    const { items, total } = xpBreakdownFor({ outcome: 'win', correctCount: 7, questionCount: 7, isFirstToday: true, dailyStreak: 3 });
    expect(items.map((i) => i.key)).toEqual(['win', 'correct', 'perfect', 'daily_first', 'daily_streak']);
    expect(total).toBe(50 + 70 + 25 + 20 + 15);
    expect(xpBreakdownFor({ outcome: 'loss', correctCount: 0, questionCount: 7, isFirstToday: false, dailyStreak: 1 }).total).toBe(15);
    expect(xpBreakdownFor({ outcome: 'draw', correctCount: 2, questionCount: 2, isFirstToday: false, dailyStreak: 1 }).total).toBe(30 + 20);
  });

  test('tiers and badges', () => {
    expect(tierForXp(0)).toBe('Bronze');
    expect(tierForXp(499)).toBe('Bronze');
    expect(tierForXp(500)).toBe('Silver');
    expect(tierForXp(12000)).toBe('Master');
    expect(rankInfo(1600)).toEqual({ tier: 'Gold', nextTier: 'Platinum', nextTierXp: 3500 });
    expect(rankInfo(20000).nextTier).toBeNull();

    const stats = { matchesPlayed: 1, wins: 1, currentWinStreak: 1, dailyStreak: 1, correctAnswers: 3 };
    expect(evaluateBadges(stats, { perfect: true }, [])).toEqual(['first_match', 'first_win', 'perfect_match']);
    expect(evaluateBadges(stats, { perfect: true }, ['first_match', 'first_win', 'perfect_match'])).toEqual([]);
    expect(evaluateBadges({ ...stats, wins: 5, currentWinStreak: 3 }, { perfect: false }, ['first_match', 'first_win'])).toEqual(['five_wins', 'win_streak_3']);
  });

  test('ISO weeks', () => {
    const { weekKey, weekStart, weekEnd } = weekBounds(new Date('2026-10-06T12:00:00Z'));
    expect(weekKey).toBe('2026-W41');
    expect(new Date(weekStart).toISOString()).toBe('2026-10-05T00:00:00.000Z');
    expect(new Date(weekEnd).toISOString()).toBe('2026-10-11T23:59:59.999Z');
    expect(weekBounds(new Date('2027-01-01T00:00:00Z')).weekKey).toBe('2026-W53');
    expect(dayDiff(Date.parse('2026-10-05T23:59:00Z'), Date.parse('2026-10-06T00:01:00Z'))).toBe(1);
  });
});
