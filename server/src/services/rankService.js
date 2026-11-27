'use strict';

const TIERS = [
  { tier: 'Bronze', minXp: 0 },
  { tier: 'Silver', minXp: 500 },
  { tier: 'Gold', minXp: 1500 },
  { tier: 'Platinum', minXp: 3500 },
  { tier: 'Diamond', minXp: 7000 },
  { tier: 'Master', minXp: 12000 },
];

function tierForXp(xp) {
  let current = TIERS[0];
  for (const t of TIERS) if (xp >= t.minXp) current = t;
  return current.tier;
}

function rankInfo(xp) {
  let index = 0;
  for (let i = 0; i < TIERS.length; i += 1) if (xp >= TIERS[i].minXp) index = i;
  const next = TIERS[index + 1] || null;
  return {
    tier: TIERS[index].tier,
    nextTier: next ? next.tier : null,
    nextTierXp: next ? next.minXp : null,
  };
}

module.exports = { TIERS, tierForXp, rankInfo };
