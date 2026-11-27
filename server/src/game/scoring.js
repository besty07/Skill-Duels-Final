'use strict';

// Pure scoring / XP rules. Kept side-effect free so they can be unit tested.

const BASE_POINTS = 100;
const SPEED_BONUS_MAX = 50;

const XP = {
  win: 50,
  draw: 30,
  loss: 15,
  perCorrect: 10,
  perfect: 25,
  dailyFirst: 20,
  dailyStreakPerDay: 5,
  dailyStreakMaxDays: 6,
};

/** Points for a single answer. */
function pointsFor({ correct, timeMs, timeLimitMs }) {
  if (!correct) return 0;
  const remaining = Math.max(0, Math.min(timeLimitMs, timeLimitMs - timeMs));
  return BASE_POINTS + Math.round((SPEED_BONUS_MAX * remaining) / timeLimitMs);
}

/**
 * Decide outcomes for two players.
 * @param {{userId:string, score:number}[]} players
 * @param {{forfeiterId?: string|null}} opts
 * @returns {{winnerId: string|null, draw: boolean, outcomes: Record<string,'win'|'loss'|'draw'>}}
 */
function decideOutcome(players, { forfeiterId = null } = {}) {
  const [a, b] = players;
  if (forfeiterId) {
    const winner = players.find((p) => p.userId !== forfeiterId);
    return {
      winnerId: winner ? winner.userId : null,
      draw: false,
      outcomes: Object.fromEntries(players.map((p) => [p.userId, p.userId === forfeiterId ? 'loss' : 'win'])),
    };
  }
  if (a.score === b.score) {
    return { winnerId: null, draw: true, outcomes: { [a.userId]: 'draw', [b.userId]: 'draw' } };
  }
  const winner = a.score > b.score ? a : b;
  const loser = winner === a ? b : a;
  return { winnerId: winner.userId, draw: false, outcomes: { [winner.userId]: 'win', [loser.userId]: 'loss' } };
}

/**
 * XP breakdown for one player.
 * @param {{outcome:'win'|'loss'|'draw', correctCount:number, questionCount:number, isFirstToday:boolean, dailyStreak:number}} p
 */
function xpBreakdownFor({ outcome, correctCount, questionCount, isFirstToday, dailyStreak }) {
  const items = [];
  if (outcome === 'win') items.push({ key: 'win', label: 'Victory', xp: XP.win });
  else if (outcome === 'draw') items.push({ key: 'draw', label: 'Draw', xp: XP.draw });
  else items.push({ key: 'loss', label: 'Participation', xp: XP.loss });

  if (correctCount > 0) {
    items.push({
      key: 'correct',
      label: `${correctCount} correct answer${correctCount === 1 ? '' : 's'}`,
      xp: XP.perCorrect * correctCount,
    });
  }
  if (questionCount >= 3 && correctCount === questionCount) {
    items.push({ key: 'perfect', label: 'Perfect match', xp: XP.perfect });
  }
  if (isFirstToday) items.push({ key: 'daily_first', label: 'First duel today', xp: XP.dailyFirst });
  if (isFirstToday && dailyStreak >= 2) {
    const days = Math.min(dailyStreak, XP.dailyStreakMaxDays);
    items.push({ key: 'daily_streak', label: `${dailyStreak}-day streak bonus`, xp: XP.dailyStreakPerDay * days });
  }
  const total = items.reduce((sum, i) => sum + i.xp, 0);
  return { items, total };
}

module.exports = { XP, BASE_POINTS, SPEED_BONUS_MAX, pointsFor, decideOutcome, xpBreakdownFor };
