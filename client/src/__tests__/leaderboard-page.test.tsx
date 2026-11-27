/**
 * Tests for pages/Leaderboard.tsx — global + weekly rankings (FR-06, FR-07, AC-05, NFR-05).
 *
 * The API is mocked at the fetch layer so react-query, the API module and the
 * page are exercised together.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Leaderboard } from '@/pages/Leaderboard';
import type { GlobalLeaderboard, WeeklyLeaderboard } from '@/types';
import { authedAs, jsonResponse, makeLeaderboardEntry, makeUser, makeWeeklyEntry, mockFetchRoutes, renderWithProviders } from './test-utils';

vi.mock('@/lib/socket', () => ({
  resetSocket: vi.fn(),
  getSocket: vi.fn(),
  connectSocket: vi.fn(),
  disconnectSocket: vi.fn(),
  emitWithAck: vi.fn(),
  isSocketError: () => false,
}));

const me = makeUser({ id: 'user-2', username: 'bob', xp: 900 });

function globalBoard(overrides: Partial<GlobalLeaderboard> = {}): GlobalLeaderboard {
  return {
    entries: [
      makeLeaderboardEntry({ position: 1, userId: 'user-1', username: 'ada', xp: 1_200, tier: 'Silver', wins: 6, matchesPlayed: 10 }),
      makeLeaderboardEntry({ position: 2, userId: 'user-2', username: 'bob', xp: 900, tier: 'Silver', wins: 4, matchesPlayed: 9 }),
      makeLeaderboardEntry({ position: 3, userId: 'user-3', username: 'cara', xp: 450, tier: 'Bronze', wins: 1, matchesPlayed: 3 }),
      makeLeaderboardEntry({ position: 4, userId: 'user-4', username: 'dave', xp: 10, tier: 'Bronze', wins: 0, matchesPlayed: 0 }),
    ],
    page: 1,
    limit: 25,
    total: 4,
    me: makeLeaderboardEntry({ position: 2, userId: 'user-2', username: 'bob', xp: 900, tier: 'Silver', wins: 4, matchesPlayed: 9 }),
    ...overrides,
  };
}

function weeklyBoard(overrides: Partial<WeeklyLeaderboard> = {}): WeeklyLeaderboard {
  return {
    weekKey: '2026-W41',
    weekStart: Date.UTC(2026, 9, 5),
    weekEnd: Date.UTC(2026, 9, 12),
    entries: [
      makeWeeklyEntry({ position: 1, userId: 'user-3', username: 'cara', xpEarned: 300, matchesPlayed: 4, wins: 3 }),
      makeWeeklyEntry({ position: 2, userId: 'user-1', username: 'ada', xpEarned: 120, matchesPlayed: 2, wins: 1 }),
    ],
    page: 1,
    limit: 25,
    total: 2,
    me: { position: 9, xpEarned: 15, wins: 0 },
    ...overrides,
  };
}

function renderPage(routes: Parameters<typeof mockFetchRoutes>[0]) {
  const mocks = mockFetchRoutes(routes);
  const utils = renderWithProviders(<Leaderboard />, { auth: authedAs(me) });
  return { ...utils, ...mocks };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Leaderboard page — global board (AC-05)', () => {
  it('requests the global board with pagination params and an auth header', async () => {
    const { fetchMock, calls } = renderPage({ 'GET /api/leaderboard/global': globalBoard() });
    await screen.findByRole('table');
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url, 'http://localhost');
    expect(url.pathname).toBe('/api/leaderboard/global');
    expect(url.searchParams.get('page')).toBe('1');
    expect(url.searchParams.get('limit')).toBe('25');
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer test-token');
    expect(document.title).toBe('Leaderboard · SkillDuels');
  });

  it('shows a loading skeleton first, then rows in server order (XP descending)', async () => {
    renderPage({ 'GET /api/leaderboard/global': globalBoard() });
    expect(document.querySelector('.skeleton-block')).toBeInTheDocument();

    const table = await screen.findByRole('table');
    const rows = within(table).getAllByRole('row').slice(1); // skip header
    expect(rows).toHaveLength(4);
    const names = rows.map((r) => within(r).getByRole('link').querySelector('.strong')!.textContent);
    expect(names).toEqual(['ada', 'bob', 'cara', 'dave']);
    const xp = rows.map((r) => within(r).getAllByRole('cell')[3].textContent);
    expect(xp).toEqual(['1,200', '900', '450', '10']);
    // Verify descending order programmatically rather than trusting fixtures.
    const nums = xp.map((s) => Number(s!.replace(/,/g, '')));
    expect([...nums].sort((a, b) => b - a)).toEqual(nums);
  });

  it('renders accessible column headers and a caption', async () => {
    renderPage({ 'GET /api/leaderboard/global': globalBoard() });
    const table = await screen.findByRole('table', { name: /Global leaderboard ranked by lifetime XP/ });
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(['Rank', 'Player', 'Tier', 'XP', 'Wins', 'Played', 'Win rate']);
    within(table).getAllByRole('columnheader').forEach((h) => expect(h).toHaveAttribute('scope', 'col'));
  });

  it('gives the top three medals with ordinal labels and plain numbers after', async () => {
    renderPage({ 'GET /api/leaderboard/global': globalBoard() });
    await screen.findByRole('table');
    expect(screen.getByLabelText('1st place, Gold')).toHaveTextContent('1');
    expect(screen.getByLabelText('2nd place, Silver')).toHaveTextContent('2');
    expect(screen.getByLabelText('3rd place, Bronze')).toHaveTextContent('3');
    const row4 = screen.getByTestId('row-leaderboard-4');
    expect(within(row4).getAllByRole('cell')[0]).toHaveTextContent('4');
    expect(within(row4).queryByLabelText(/place/)).not.toBeInTheDocument();
  });

  it('highlights my row, tags it "you", links it to /profile and others to /players/:id', async () => {
    renderPage({ 'GET /api/leaderboard/global': globalBoard() });
    await screen.findByRole('table');
    const mine = screen.getByTestId('row-leaderboard-2');
    expect(mine).toHaveClass('is-me');
    expect(within(mine).getByText('you')).toBeInTheDocument();
    expect(within(mine).getByRole('link')).toHaveAttribute('href', '/profile');
    expect(within(screen.getByTestId('row-leaderboard-1')).getByRole('link')).toHaveAttribute('href', '/players/user-1');
    expect(screen.getByTestId('row-leaderboard-1')).not.toHaveClass('is-me');
  });

  it('computes win rate per row and shows tiers', async () => {
    renderPage({ 'GET /api/leaderboard/global': globalBoard() });
    await screen.findByRole('table');
    const cells = (n: number) => within(screen.getByTestId(`row-leaderboard-${n}`)).getAllByRole('cell');
    expect(cells(1)[2]).toHaveTextContent('Silver');
    expect(cells(1)[6]).toHaveTextContent('60%');
    expect(cells(2)[6]).toHaveTextContent('44%');
    expect(cells(4)[6]).toHaveTextContent('0%'); // 0 played → no divide-by-zero
  });

  it('shows my standing card from the `me` payload', async () => {
    renderPage({ 'GET /api/leaderboard/global': globalBoard() });
    const card = await screen.findByTestId('card-my-standing');
    expect(card).toHaveTextContent('Your standing');
    expect(card).toHaveTextContent('2nd overall');
    expect(card).not.toHaveTextContent('not on this page');
    expect(card).toHaveTextContent('900');
    expect(card).toHaveTextContent('4'); // wins
  });

  it('notes when I am ranked but not on the visible page', async () => {
    renderPage({
      'GET /api/leaderboard/global': globalBoard({
        me: makeLeaderboardEntry({ position: 57, userId: 'user-2', username: 'bob', xp: 900 }),
        entries: globalBoard().entries.filter((e) => e.userId !== 'user-2'),
      }),
    });
    const card = await screen.findByTestId('card-my-standing');
    expect(card).toHaveTextContent('57th overall · not on this page');
  });

  it('omits the standing card when the server reports no entry for me', async () => {
    renderPage({ 'GET /api/leaderboard/global': globalBoard({ me: null }) });
    await screen.findByRole('table');
    expect(screen.queryByTestId('card-my-standing')).not.toBeInTheDocument();
  });

  it('renders an empty state with a call to action when there are no entries', async () => {
    renderPage({ 'GET /api/leaderboard/global': globalBoard({ entries: [], total: 0, me: null }) });
    expect(await screen.findByRole('heading', { name: 'The board is empty' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Find a duel' })).toHaveAttribute('href', '/play');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('surfaces API errors in an alert', async () => {
    renderPage({ 'GET /api/leaderboard/global': () => jsonResponse({ error: { code: 'SERVER', message: 'Leaderboard unavailable' } }, { status: 500 }) });
    expect(await screen.findByRole('alert')).toHaveTextContent('Leaderboard unavailable');
  });

  it('paginates: hides controls when one page, requests page 2 on Next', async () => {
    const page2 = globalBoard({
      page: 2,
      total: 30,
      entries: [makeLeaderboardEntry({ position: 26, userId: 'user-26', username: 'zed', xp: 1 })],
    });
    const { calls } = renderPage({
      'GET /api/leaderboard/global': (_init, url) => (new URL(url, 'http://x').searchParams.get('page') === '2' ? page2 : globalBoard({ total: 30 })),
    });
    await screen.findByRole('table');
    const nav = screen.getByRole('navigation', { name: 'Pagination' });
    expect(nav).toHaveTextContent('Page 1 of 2');

    await userEvent.click(within(nav).getByRole('button', { name: 'Next' }));
    await screen.findByTestId('row-leaderboard-26');
    expect(screen.getByRole('navigation', { name: 'Pagination' })).toHaveTextContent('Page 2 of 2');
    const last = new URL(calls.at(-1)!.url, 'http://x');
    expect(last.searchParams.get('page')).toBe('2');
  });

  it('does not render pagination when results fit on one page', async () => {
    renderPage({ 'GET /api/leaderboard/global': globalBoard() });
    await screen.findByRole('table');
    expect(screen.queryByRole('navigation', { name: 'Pagination' })).not.toBeInTheDocument();
  });
});

describe('Leaderboard page — weekly board (FR-07)', () => {
  it('only fetches the weekly board after switching tabs, and renders its columns', async () => {
    const { calls } = renderPage({
      'GET /api/leaderboard/global': globalBoard(),
      'GET /api/leaderboard/weekly': weeklyBoard(),
    });
    await screen.findByRole('table');
    expect(calls.map((c) => c.url.split('?')[0])).toEqual(['/api/leaderboard/global']);

    await userEvent.click(screen.getByRole('tab', { name: 'This week' }));
    expect(screen.getByRole('tab', { name: 'This week' })).toHaveAttribute('aria-selected', 'true');

    const table = await screen.findByRole('table', { name: /Weekly leaderboard for 2026-W41/ });
    expect(calls.map((c) => c.url.split('?')[0])).toEqual(['/api/leaderboard/global', '/api/leaderboard/weekly']);
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(headers).toEqual(['Rank', 'Player', 'XP this week', 'Wins', 'Played', 'Win rate']);

    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getByRole('link').querySelector('.strong')!.textContent)).toEqual(['cara', 'ada']);
    expect(rows.map((r) => within(r).getAllByRole('cell')[2].textContent)).toEqual(['300', '120']);
    expect(screen.getByText(/Resets Monday 00:00 UTC/)).toBeInTheDocument();
  });

  it('shows my weekly standing even when I am not on the page', async () => {
    renderPage({ 'GET /api/leaderboard/global': globalBoard(), 'GET /api/leaderboard/weekly': weeklyBoard() });
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('tab', { name: 'This week' }));
    const card = await screen.findByTestId('card-my-standing');
    await waitFor(() => expect(card).toHaveTextContent('9th this week · not on this page'));
    expect(card).toHaveTextContent('XP this week');
    expect(card).toHaveTextContent('15');
  });

  it('shows the weekly empty state copy', async () => {
    renderPage({
      'GET /api/leaderboard/global': globalBoard(),
      'GET /api/leaderboard/weekly': weeklyBoard({ entries: [], total: 0, me: null }),
    });
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('tab', { name: 'This week' }));
    expect(await screen.findByRole('heading', { name: 'Nobody has duelled this week' })).toBeInTheDocument();
  });

  it('keeps separate page state per board', async () => {
    const { calls } = renderPage({
      'GET /api/leaderboard/global': globalBoard({ total: 60 }),
      'GET /api/leaderboard/weekly': weeklyBoard({ total: 60 }),
    });
    await screen.findByRole('table');
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(new URL(calls.at(-1)!.url, 'http://x').searchParams.get('page')).toBe('2'));

    await userEvent.click(screen.getByRole('tab', { name: 'This week' }));
    await waitFor(() => expect(calls.at(-1)!.url.startsWith('/api/leaderboard/weekly')).toBe(true));
    expect(new URL(calls.at(-1)!.url, 'http://x').searchParams.get('page')).toBe('1');
    expect(screen.getByRole('navigation', { name: 'Pagination' })).toHaveTextContent('Page 1 of 3');
  });
});
