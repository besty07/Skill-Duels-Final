import type { Tier } from '@/types';

/** Rank tiers by lifetime XP (CONTRACT §1.4). */
export const TIERS: Array<{ tier: Tier; minXp: number }> = [
  { tier: 'Bronze', minXp: 0 },
  { tier: 'Silver', minXp: 500 },
  { tier: 'Gold', minXp: 1500 },
  { tier: 'Platinum', minXp: 3500 },
  { tier: 'Diamond', minXp: 7000 },
  { tier: 'Master', minXp: 12000 },
];

export function tierForXp(xp: number): Tier {
  let current: Tier = 'Bronze';
  for (const t of TIERS) if (xp >= t.minXp) current = t.tier;
  return current;
}

export function tierIndex(tier: Tier): number {
  return Math.max(
    0,
    TIERS.findIndex((t) => t.tier === tier),
  );
}

/** Progress (0–1) through the current tier, plus XP needed for the next one. */
export function tierProgress(xp: number): { tier: Tier; next: Tier | null; progress: number; remaining: number; floor: number; ceiling: number | null } {
  const idx = tierIndex(tierForXp(xp));
  const floor = TIERS[idx].minXp;
  const nextEntry = TIERS[idx + 1] ?? null;
  if (!nextEntry) return { tier: TIERS[idx].tier, next: null, progress: 1, remaining: 0, floor, ceiling: null };
  const span = nextEntry.minXp - floor;
  const progress = Math.min(1, Math.max(0, (xp - floor) / span));
  return { tier: TIERS[idx].tier, next: nextEntry.tier, progress, remaining: Math.max(0, nextEntry.minXp - xp), floor, ceiling: nextEntry.minXp };
}

export function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function winRate(wins: number, played: number): number {
  if (!played) return 0;
  return Math.round((wins / played) * 100);
}

export function accuracy(correct: number, answered: number): number {
  if (!answered) return 0;
  return Math.round((correct / answered) * 100);
}

export function formatXp(xp: number): string {
  return new Intl.NumberFormat().format(Math.round(xp));
}

/** Deterministic sort used when rendering any leaderboard-like list client-side. */
export function sortByXp<T extends { xp: number; wins?: number; username: string }>(entries: T[]): T[] {
  return [...entries].sort((a, b) => b.xp - a.xp || (b.wins ?? 0) - (a.wins ?? 0) || a.username.localeCompare(b.username));
}

export function initials(name: string): string {
  const clean = name.trim();
  if (!clean) return '?';
  const parts = clean.split(/[\s_\-.]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}
