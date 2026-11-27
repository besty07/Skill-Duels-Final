'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;

// ISO week key (e.g. 2026-W41) and UTC week boundaries (Monday 00:00 → next Monday 00:00).
function weekBounds(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7; // Monday=1 .. Sunday=7
  const monday = new Date(d.getTime() - (day - 1) * DAY_MS);
  const nextMonday = new Date(monday.getTime() + 7 * DAY_MS);

  // ISO week number: Thursday of this week determines the year.
  const thursday = new Date(monday.getTime() + 3 * DAY_MS);
  const isoYear = thursday.getUTCFullYear();
  const jan1 = new Date(Date.UTC(isoYear, 0, 1));
  const week = Math.ceil(((thursday - jan1) / DAY_MS + 1) / 7);
  const weekKey = `${isoYear}-W${String(week).padStart(2, '0')}`;

  return { weekKey, weekStart: monday.getTime(), weekEnd: nextMonday.getTime() - 1 };
}

const utcDayKey = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};

const dayDiff = (fromMs, toMs) => Math.round((Date.UTC(
  new Date(toMs).getUTCFullYear(), new Date(toMs).getUTCMonth(), new Date(toMs).getUTCDate(),
) - Date.UTC(
  new Date(fromMs).getUTCFullYear(), new Date(fromMs).getUTCMonth(), new Date(fromMs).getUTCDate(),
)) / DAY_MS);

module.exports = { weekBounds, utcDayKey, dayDiff, DAY_MS };
