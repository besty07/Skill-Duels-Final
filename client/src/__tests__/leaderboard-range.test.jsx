/**
 * The weekly board's date range appears only once it is known.
 */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Leaderboard } from '@/pages/Leaderboard';
import { authedAs, makeUser, makeWeeklyEntry, mockFetchRoutes, renderWithProviders } from './test-utils';

const globalBoard = { entries: [], page: 1, limit: 25, total: 0, me: null };
const description = () => screen.getByText(/XP earned from duels finished this ISO week/);
const openWeekly = async (weekly) => {
  mockFetchRoutes({ 'GET /api/leaderboard/global': globalBoard, 'GET /api/leaderboard/weekly': weekly });
  renderWithProviders(<Leaderboard />, { auth: authedAs(makeUser()) });
  await userEvent.click(screen.getByRole('tab', { name: 'This week' }));
};

describe('weekly date range', () => {
  it('shows no empty brackets while loading', async () => {
    await openWeekly(() => new Promise(() => {}));
    expect(description()).toHaveTextContent('XP earned from duels finished this ISO week. Resets Monday 00:00 UTC.');
  });

  it('shows the range in brackets once loaded', async () => {
    await openWeekly({
      weekKey: '2026-W49',
      weekStart: Date.UTC(2026, 10, 30, 12),
      weekEnd: Date.UTC(2026, 11, 6, 12),
      entries: [makeWeeklyEntry()],
      page: 1,
      limit: 25,
      total: 1,
      me: null,
    });
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(description().textContent).toMatch(/this ISO week \([^()]*30[^()]*–[^()]*6[^()]*\)\. Resets Monday/);
  });
});
