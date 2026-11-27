/**
 * Unit tests for src/lib/results.ts — match result helpers (AC-04, FR-05).
 */
import { describe, expect, it } from 'vitest';
import {
  outcomeFor,
  outcomeForSummary,
  outcomeHeadline,
  outcomeLabel,
  splitPlayers,
  tierChanged,
  xpDelta,
} from '@/lib/results';
import type { MatchResult, MatchResultPlayer, MatchSummary } from '@/types';

function player(overrides: Partial<MatchResultPlayer> & { userId: string }): MatchResultPlayer {
  return {
    username: overrides.userId,
    score: 0,
    correctCount: 0,
    outcome: 'loss',
    xpEarned: 0,
    xpBefore: 0,
    xpAfter: 0,
    tierBefore: 'Bronze',
    tierAfter: 'Bronze',
    xpBreakdown: [],
    newBadges: [],
    ...overrides,
  };
}

function result(overrides: Partial<MatchResult> = {}): MatchResult {
  return {
    winnerId: 'u1',
    draw: false,
    endReason: 'completed',
    finishedAt: 1_700_000_000_000,
    players: [
      player({ userId: 'u1', outcome: 'win', score: 300, xpBefore: 100, xpAfter: 180 }),
      player({ userId: 'u2', outcome: 'loss', score: 150, xpBefore: 600, xpAfter: 620 }),
    ],
    ...overrides,
  };
}

describe('outcomeFor', () => {
  it('prefers the per-player outcome reported by the server', () => {
    const r = result();
    expect(outcomeFor(r, 'u1')).toBe('win');
    expect(outcomeFor(r, 'u2')).toBe('loss');
  });

  it('falls back to draw flag / winnerId when the user is not in players[]', () => {
    expect(outcomeFor(result({ draw: true, winnerId: null }), 'ghost')).toBe('draw');
    expect(outcomeFor(result({ winnerId: 'ghost' }), 'ghost')).toBe('win');
    expect(outcomeFor(result(), 'ghost')).toBe('loss');
  });
});

describe('outcomeForSummary', () => {
  const summary = (overrides: Partial<MatchSummary> = {}): MatchSummary => ({
    id: 'm1',
    status: 'finished',
    category: { id: 'c1', name: 'Logic' },
    questionCount: 5,
    players: [],
    winnerId: 'u1',
    draw: false,
    endReason: 'completed',
    startedAt: 1,
    finishedAt: 2,
    ...overrides,
  });

  it('derives win / loss / draw from summary fields', () => {
    expect(outcomeForSummary(summary(), 'u1')).toBe('win');
    expect(outcomeForSummary(summary(), 'u2')).toBe('loss');
    expect(outcomeForSummary(summary({ draw: true, winnerId: null }), 'u1')).toBe('draw');
  });

  it('draw flag takes precedence over winnerId', () => {
    expect(outcomeForSummary(summary({ draw: true, winnerId: 'u1' }), 'u1')).toBe('draw');
  });
});

describe('outcomeLabel', () => {
  it('maps outcomes to short labels', () => {
    expect(outcomeLabel('win')).toBe('Victory');
    expect(outcomeLabel('loss')).toBe('Defeat');
    expect(outcomeLabel('draw')).toBe('Draw');
  });
});

describe('outcomeHeadline', () => {
  it('describes normal completions by outcome', () => {
    expect(outcomeHeadline('win', 'completed', false)).toBe('You won the duel');
    expect(outcomeHeadline('loss', 'completed', false)).toBe('Lost this one');
    expect(outcomeHeadline('draw', 'completed', false)).toBe('Dead heat');
  });

  it('forfeit copy depends on who forfeited, regardless of outcome', () => {
    expect(outcomeHeadline('loss', 'forfeit', true)).toBe('You forfeited');
    expect(outcomeHeadline('win', 'forfeit', false)).toBe('Opponent forfeited');
  });

  it('abandoned matches get a neutral headline', () => {
    expect(outcomeHeadline('draw', 'abandoned', false)).toBe('Match abandoned');
    expect(outcomeHeadline('win', 'abandoned', true)).toBe('Match abandoned');
  });
});

describe('splitPlayers', () => {
  it('separates me from the opponent in a two-player match', () => {
    const { me, opponent } = splitPlayers(result().players, 'u2');
    expect(me?.userId).toBe('u2');
    expect(opponent?.userId).toBe('u1');
  });

  it('returns undefined me when the viewer is a spectator', () => {
    const { me, opponent } = splitPlayers(result().players, 'ghost');
    expect(me).toBeUndefined();
    expect(opponent?.userId).toBe('u1'); // first non-matching player
  });

  it('handles an empty player list', () => {
    expect(splitPlayers([], 'u1')).toEqual({ me: undefined, opponent: undefined });
  });
});

describe('xpDelta', () => {
  it('is xpAfter - xpBefore', () => {
    expect(xpDelta(player({ userId: 'a', xpBefore: 100, xpAfter: 180 }))).toBe(80);
    expect(xpDelta(player({ userId: 'a', xpBefore: 100, xpAfter: 100 }))).toBe(0);
  });

  it('supports negative deltas (future penalty rules) and missing players', () => {
    expect(xpDelta(player({ userId: 'a', xpBefore: 100, xpAfter: 90 }))).toBe(-10);
    expect(xpDelta(undefined)).toBe(0);
  });
});

describe('tierChanged', () => {
  it('detects promotion across a tier boundary', () => {
    expect(tierChanged(player({ userId: 'a', tierBefore: 'Bronze', tierAfter: 'Silver' }))).toBe(true);
    expect(tierChanged(player({ userId: 'a', tierBefore: 'Gold', tierAfter: 'Gold' }))).toBe(false);
    expect(tierChanged(undefined)).toBe(false);
  });
});
