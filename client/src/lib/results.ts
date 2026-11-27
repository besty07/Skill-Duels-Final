import type { MatchResult, MatchResultPlayer, MatchSummary, Outcome } from '@/types';

export function outcomeFor(result: MatchResult, userId: string): Outcome {
  const me = result.players.find((p) => p.userId === userId);
  if (me?.outcome) return me.outcome;
  if (result.draw || result.endReason === 'abandoned') return 'draw';
  return result.winnerId === userId ? 'win' : 'loss';
}

export function outcomeForSummary(match: MatchSummary, userId: string): Outcome {
  if (match.draw) return 'draw';
  if (match.winnerId === userId) return 'win';
  return 'loss';
}

export function outcomeLabel(outcome: Outcome): string {
  return outcome === 'win' ? 'Victory' : outcome === 'loss' ? 'Defeat' : 'Draw';
}

export function outcomeHeadline(outcome: Outcome, endReason: MatchResult['endReason'], iForfeited: boolean): string {
  if (endReason === 'forfeit') return iForfeited ? 'You forfeited' : 'Opponent forfeited';
  if (endReason === 'abandoned') return 'Match abandoned';
  if (outcome === 'win') return 'You won the duel';
  if (outcome === 'loss') return 'Lost this one';
  return 'Dead heat';
}

export function splitPlayers<T extends { userId: string }>(players: T[], userId: string): { me: T | undefined; opponent: T | undefined } {
  return { me: players.find((p) => p.userId === userId), opponent: players.find((p) => p.userId !== userId) };
}

export function xpDelta(player: MatchResultPlayer | undefined): number {
  if (!player) return 0;
  return player.xpAfter - player.xpBefore;
}

export function tierChanged(player: MatchResultPlayer | undefined): boolean {
  return Boolean(player && player.tierBefore !== player.tierAfter);
}
