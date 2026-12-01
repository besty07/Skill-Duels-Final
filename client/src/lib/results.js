export function outcomeFor(result, userId) {
  const me = result.players.find((p) => p.userId === userId);
  if (me?.outcome) return me.outcome;
  if (result.draw || result.endReason === 'abandoned') return 'draw';
  return result.winnerId === userId ? 'win' : 'loss';
}

export function outcomeForSummary(match, userId) {
  if (match.draw) return 'draw';
  if (match.winnerId === userId) return 'win';
  return 'loss';
}

export function outcomeLabel(outcome) {
  return outcome === 'win' ? 'Victory' : outcome === 'loss' ? 'Defeat' : 'Draw';
}

export function outcomeHeadline(outcome, endReason, iForfeited) {
  if (endReason === 'forfeit') return iForfeited ? 'You forfeited' : 'Opponent forfeited';
  if (endReason === 'abandoned') return 'Match abandoned';
  if (outcome === 'win') return 'You won the duel';
  if (outcome === 'loss') return 'Lost this one';
  return 'Dead heat';
}

export function splitPlayers(players, userId) {
  return { me: players.find((p) => p.userId === userId), opponent: players.find((p) => p.userId !== userId) };
}

export function xpDelta(player) {
  if (!player) return 0;
  return player.xpAfter - player.xpBefore;
}

export function tierChanged(player) {
  return Boolean(player && player.tierBefore !== player.tierAfter);
}
