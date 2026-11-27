'use strict';

const BADGES = [
  { key: 'first_match', name: 'Debut', description: 'Finish your first match', icon: '🎮' },
  { key: 'first_win', name: 'First Blood', description: 'Win your first match', icon: '🏆' },
  { key: 'five_wins', name: 'Gladiator', description: 'Win 5 matches', icon: '⚔️' },
  { key: 'perfect_match', name: 'Flawless', description: 'Answer every question correctly in a match', icon: '🎯' },
  { key: 'win_streak_3', name: 'On Fire', description: 'Win 3 matches in a row', icon: '🔥' },
  { key: 'daily_streak_3', name: 'Consistent', description: 'Play on 3 consecutive days', icon: '📅' },
  { key: 'daily_streak_7', name: 'Dedicated', description: 'Play on 7 consecutive days', icon: '🗓️' },
  { key: 'veteran_25', name: 'Veteran', description: 'Finish 25 matches', icon: '🎖️' },
  { key: 'sharpshooter', name: 'Sharpshooter', description: '100 lifetime correct answers', icon: '🏹' },
];

const BADGE_BY_KEY = Object.fromEntries(BADGES.map((b) => [b.key, b]));

/**
 * Decide which new badges a user earns given their *updated* stats and the match outcome.
 * @param {object} stats updated user stats
 * @param {{perfect:boolean}} matchInfo
 * @param {string[]} owned badge keys already owned
 */
function evaluateBadges(stats, matchInfo, owned) {
  const have = new Set(owned);
  const earned = [];
  const award = (key) => {
    if (!have.has(key)) {
      have.add(key);
      earned.push(key);
    }
  };
  if (stats.matchesPlayed >= 1) award('first_match');
  if (stats.wins >= 1) award('first_win');
  if (stats.wins >= 5) award('five_wins');
  if (matchInfo.perfect) award('perfect_match');
  if (stats.currentWinStreak >= 3) award('win_streak_3');
  if (stats.dailyStreak >= 3) award('daily_streak_3');
  if (stats.dailyStreak >= 7) award('daily_streak_7');
  if (stats.matchesPlayed >= 25) award('veteran_25');
  if (stats.correctAnswers >= 100) award('sharpshooter');
  return earned;
}

const badgeDoc = (key, earnedAt = Date.now()) => ({ key, earnedAt: new Date(earnedAt) });

const presentBadge = (b) => {
  const def = BADGE_BY_KEY[b.key] || { key: b.key, name: b.key, description: '', icon: '🏅' };
  return {
    key: def.key,
    name: def.name,
    description: def.description,
    icon: def.icon,
    earnedAt: b.earnedAt ? new Date(b.earnedAt).getTime() : null,
  };
};

module.exports = { BADGES, BADGE_BY_KEY, evaluateBadges, badgeDoc, presentBadge };
