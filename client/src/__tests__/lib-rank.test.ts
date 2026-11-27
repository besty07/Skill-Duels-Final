/**
 * Unit tests for src/lib/rank.ts — XP tiers, rank formatting, leaderboard sort (FR-02, FR-06, AC-05).
 */
import { describe, expect, it } from 'vitest';
import {
  TIERS,
  accuracy,
  formatXp,
  initials,
  ordinal,
  sortByXp,
  tierForXp,
  tierIndex,
  tierProgress,
  winRate,
} from '@/lib/rank';

describe('TIERS', () => {
  it('is ordered by ascending minXp starting at Bronze/0', () => {
    expect(TIERS[0]).toEqual({ tier: 'Bronze', minXp: 0 });
    for (let i = 1; i < TIERS.length; i++) {
      expect(TIERS[i].minXp).toBeGreaterThan(TIERS[i - 1].minXp);
    }
  });
});

describe('tierForXp', () => {
  it('maps XP to the highest tier whose floor has been reached', () => {
    expect(tierForXp(0)).toBe('Bronze');
    expect(tierForXp(499)).toBe('Bronze');
    expect(tierForXp(500)).toBe('Silver');
    expect(tierForXp(1_499)).toBe('Silver');
    expect(tierForXp(1_500)).toBe('Gold');
    expect(tierForXp(3_500)).toBe('Platinum');
    expect(tierForXp(7_000)).toBe('Diamond');
    expect(tierForXp(12_000)).toBe('Master');
    expect(tierForXp(1_000_000)).toBe('Master');
  });

  it('treats negative XP as Bronze', () => {
    expect(tierForXp(-50)).toBe('Bronze');
  });
});

describe('tierIndex', () => {
  it('returns the position in TIERS', () => {
    expect(tierIndex('Bronze')).toBe(0);
    expect(tierIndex('Master')).toBe(TIERS.length - 1);
  });

  it('falls back to 0 for an unknown tier value', () => {
    expect(tierIndex('Wood' as never)).toBe(0);
  });
});

describe('tierProgress', () => {
  it('reports progress through the current tier', () => {
    const p = tierProgress(250);
    expect(p.tier).toBe('Bronze');
    expect(p.next).toBe('Silver');
    expect(p.floor).toBe(0);
    expect(p.ceiling).toBe(500);
    expect(p.progress).toBeCloseTo(0.5);
    expect(p.remaining).toBe(250);
  });

  it('is 0 at the floor of a tier and <1 just below the next', () => {
    expect(tierProgress(500).progress).toBe(0);
    expect(tierProgress(500).remaining).toBe(1_000);
    expect(tierProgress(1_499).progress).toBeLessThan(1);
    expect(tierProgress(1_499).remaining).toBe(1);
  });

  it('caps at the top tier with no next tier', () => {
    const p = tierProgress(50_000);
    expect(p.tier).toBe('Master');
    expect(p.next).toBeNull();
    expect(p.ceiling).toBeNull();
    expect(p.progress).toBe(1);
    expect(p.remaining).toBe(0);
    expect(p.floor).toBe(12_000);
  });

  it('clamps progress into [0,1] for negative XP', () => {
    const p = tierProgress(-100);
    expect(p.progress).toBe(0);
    expect(p.remaining).toBe(600);
  });
});

describe('ordinal', () => {
  it('handles 1st/2nd/3rd and the 11–13 exceptions', () => {
    expect(ordinal(1)).toBe('1st');
    expect(ordinal(2)).toBe('2nd');
    expect(ordinal(3)).toBe('3rd');
    expect(ordinal(4)).toBe('4th');
    expect(ordinal(11)).toBe('11th');
    expect(ordinal(12)).toBe('12th');
    expect(ordinal(13)).toBe('13th');
    expect(ordinal(21)).toBe('21st');
    expect(ordinal(22)).toBe('22nd');
    expect(ordinal(23)).toBe('23rd');
    expect(ordinal(101)).toBe('101st');
    expect(ordinal(111)).toBe('111th');
    expect(ordinal(112)).toBe('112th');
    expect(ordinal(0)).toBe('0th');
  });
});

describe('winRate / accuracy', () => {
  it('returns whole percentages and guards divide-by-zero', () => {
    expect(winRate(0, 0)).toBe(0);
    expect(winRate(1, 3)).toBe(33);
    expect(winRate(2, 3)).toBe(67);
    expect(winRate(5, 5)).toBe(100);
    expect(accuracy(0, 0)).toBe(0);
    expect(accuracy(7, 10)).toBe(70);
    expect(accuracy(1, 8)).toBe(13);
  });
});

describe('formatXp', () => {
  it('rounds and uses locale thousands separators', () => {
    expect(formatXp(0)).toBe(new Intl.NumberFormat().format(0));
    expect(formatXp(1234.6)).toBe(new Intl.NumberFormat().format(1235));
    expect(formatXp(1_000_000)).toBe(new Intl.NumberFormat().format(1_000_000));
  });
});

describe('sortByXp (AC-05: leaderboard ordered by XP earned)', () => {
  const rows = [
    { username: 'cara', xp: 300, wins: 2 },
    { username: 'bob', xp: 900, wins: 1 },
    { username: 'alice', xp: 900, wins: 4 },
    { username: 'dave', xp: 900, wins: 4 },
    { username: 'erin', xp: 0, wins: 0 },
  ];

  it('sorts by XP descending', () => {
    const sorted = sortByXp(rows);
    expect(sorted.map((r) => r.xp)).toEqual([900, 900, 900, 300, 0]);
  });

  it('breaks XP ties by wins desc, then username asc', () => {
    const sorted = sortByXp(rows);
    expect(sorted.slice(0, 3).map((r) => r.username)).toEqual(['alice', 'dave', 'bob']);
  });

  it('is deterministic (idempotent on already-sorted input)', () => {
    const once = sortByXp(rows);
    expect(sortByXp(once)).toEqual(once);
  });

  it('does not mutate the input array', () => {
    const copy = [...rows];
    sortByXp(rows);
    expect(rows).toEqual(copy);
  });

  it('treats missing wins as 0', () => {
    const sorted = sortByXp([
      { username: 'z', xp: 10 },
      { username: 'a', xp: 10, wins: 1 },
    ]);
    expect(sorted.map((r) => r.username)).toEqual(['a', 'z']);
  });

  it('handles an empty list', () => {
    expect(sortByXp([])).toEqual([]);
  });
});

describe('initials', () => {
  it('uses the first letters of two words when available', () => {
    expect(initials('Ada Lovelace')).toBe('AL');
    expect(initials('grace_hopper')).toBe('GH');
    expect(initials('linus-torvalds')).toBe('LT');
    expect(initials('first.last')).toBe('FL');
  });

  it('falls back to the first two characters for single words', () => {
    expect(initials('alice')).toBe('AL');
    expect(initials('x')).toBe('X');
  });

  it('returns ? for empty input', () => {
    expect(initials('')).toBe('?');
    expect(initials('   ')).toBe('?');
  });
});
