/**
 * Every data block shows an error with a retry when its request fails — never a misleading empty state.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Dashboard } from '@/pages/Dashboard';
import { Categories } from '@/pages/Categories';
import { HistoryPage } from '@/pages/History';
import { Leaderboard } from '@/pages/Leaderboard';
import { Profile } from '@/pages/Profile';
import { MatchReview } from '@/pages/MatchReview';
import { Lobby } from '@/pages/Lobby';
import { AdminOverview } from '@/pages/admin/AdminOverview';
import { AdminCategories } from '@/pages/admin/AdminCategories';
import { AdminQuestions } from '@/pages/admin/AdminQuestions';
import {
  authedAs,
  jsonResponse,
  makeAdmin,
  makeBadge,
  makeLeaderboardEntry,
  makeUser,
  mockFetchRoutes,
  renderWithProviders,
} from './test-utils';

const fail = (status = 500) => () => jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Boom' } }, { status });

const category = { id: 'cat-1', name: 'Logic', slug: 'logic', description: 'Puzzles', icon: '🧩', isActive: true, questionCount: 5 };
const summary = {
  id: 'match-1',
  status: 'finished',
  mode: 'queue',
  category: { id: 'cat-1', name: 'Logic' },
  questionCount: 5,
  players: [
    { userId: 'user-1', username: 'ada', score: 420, correctCount: 4, outcome: 'win', xpEarned: 80 },
    { userId: 'user-2', username: 'bob', score: 210, correctCount: 2, outcome: 'loss', xpEarned: 35 },
  ],
  winnerId: 'user-1',
  draw: false,
  endReason: 'completed',
  startedAt: 1_700_000_000_000,
  finishedAt: 1_700_000_100_000,
};

const ok = {
  'GET /api/profile': { user: makeUser(), weekly: null, recentMatches: [summary] },
  'GET /api/profile/history': { matches: [summary], page: 1, limit: 20, total: 1 },
  'GET /api/profile/user-2': { user: makeUser({ id: 'user-2', username: 'bob' }), weekly: null, recentMatches: [] },
  'GET /api/badges': { badges: [makeBadge()] },
  'GET /api/categories': { categories: [category] },
  'GET /api/leaderboard/global': { entries: [makeLeaderboardEntry({ userId: 'user-9', username: 'grace' })], page: 1, limit: 50, total: 1, me: null },
  'GET /api/matches/match-1': { match: { ...summary, review: [] } },
  'GET /api/admin/stats': { users: 3, categories: 1, questions: 5, matches: { active: 0, finished: 2 }, onlineUsers: 1, queueSize: 0, openRooms: 0 },
  'GET /api/admin/categories': { categories: [category] },
  'GET /api/admin/questions': {
    questions: [{ id: 'q-1', categoryId: 'cat-1', text: 'What is two plus two?', options: ['3', '4'], correctIndex: 1, difficulty: 'easy', explanation: '', timeLimitMs: 15000, isActive: true }],
    page: 1,
    limit: 20,
    total: 1,
  },
};

const player = () => authedAs(makeUser());
const admin = () => authedAs(makeAdmin());

// failing route, page, what must not be shown, what appears after a successful retry
const cases = [
  { name: 'Dashboard recent duels', route: 'GET /api/profile', ui: <Dashboard />, auth: player, empty: 'No duels yet', after: /Logic · 5 questions/ },
  { name: 'Dashboard top players', route: 'GET /api/leaderboard/global', ui: <Dashboard />, auth: player, empty: 'Board is empty', after: 'grace' },
  { name: 'Categories', route: 'GET /api/categories', ui: <Categories />, auth: player, empty: 'No categories yet', after: 'Logic' },
  { name: 'History', route: 'GET /api/profile/history', ui: <HistoryPage />, auth: player, empty: 'No duels on record', after: /Logic · 5 questions/ },
  { name: 'Leaderboard', route: 'GET /api/leaderboard/global', ui: <Leaderboard />, auth: player, empty: 'The board is empty', after: 'grace' },
  { name: 'Profile', route: 'GET /api/profile', ui: <Profile />, auth: player, empty: 'No duels yet', after: /Logic · 5 questions/ },
  { name: 'Profile badge catalog', route: 'GET /api/badges', ui: <Profile />, auth: player, empty: 'No badges yet', after: 'First Blood' },
  { name: 'AdminOverview statistics', route: 'GET /api/admin/stats', ui: <AdminOverview />, auth: admin, empty: null, after: 'Players' },
  { name: 'AdminOverview categories', route: 'GET /api/admin/categories', ui: <AdminOverview />, auth: admin, empty: null, after: 'Logic' },
  { name: 'AdminCategories', route: 'GET /api/admin/categories', ui: <AdminCategories />, auth: admin, empty: 'No categories', after: 'Logic' },
  { name: 'AdminQuestions list', route: 'GET /api/admin/questions', ui: <AdminQuestions />, auth: admin, empty: 'No questions yet', after: 'What is two plus two?' },
  { name: 'AdminQuestions categories', route: 'GET /api/admin/categories', ui: <AdminQuestions />, auth: admin, empty: null, after: 'Logic' },
];

describe('error states with retry', () => {
  it.each(cases)('$name: shows the error and recovers on Try again', async ({ route, ui, auth, empty, after }) => {
    let healthy = false;
    mockFetchRoutes({ ...ok, [route]: () => (healthy ? ok[route] : fail()()) });
    renderWithProviders(ui, { auth: auth() });

    expect(await screen.findByText('Boom')).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'Try again' });
    if (empty) expect(screen.queryByRole('heading', { name: empty })).not.toBeInTheDocument();

    healthy = true;
    await userEvent.click(retry);
    expect((await screen.findAllByText(after)).length).toBeGreaterThan(0);
    expect(screen.queryByText('Boom')).not.toBeInTheDocument();
  });

  it('Leaderboard keeps its rows when a refresh fails', async () => {
    let healthy = true;
    mockFetchRoutes({ ...ok, 'GET /api/leaderboard/global': () => (healthy ? ok['GET /api/leaderboard/global'] : fail()()) });
    const { queryClient } = renderWithProviders(<Leaderboard />, { auth: player(), queryClient: undefined });
    expect(await screen.findByText('grace')).toBeInTheDocument();
    healthy = false;
    await queryClient.refetchQueries();
    expect(await screen.findByText('Boom')).toBeInTheDocument();
    expect(screen.getByText('grace')).toBeInTheDocument();
  });

  it('Profile: a server error is not reported as a missing player', async () => {
    mockFetchRoutes({ ...ok, 'GET /api/profile/user-2': fail() });
    renderWithProviders(<Profile />, { auth: player(), routerProps: { initialEntries: ['/players/user-2'] }, routePath: '/players/:userId' });
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Player not found' })).not.toBeInTheDocument();
  });

  it('Profile: a 404 still reports a missing player', async () => {
    mockFetchRoutes({ ...ok, 'GET /api/profile/user-2': fail(404) });
    renderWithProviders(<Profile />, { auth: player(), routerProps: { initialEntries: ['/players/user-2'] }, routePath: '/players/:userId' });
    expect(await screen.findByRole('heading', { name: 'Player not found' })).toBeInTheDocument();
  });

  const review = { routerProps: { initialEntries: ['/matches/match-1'] }, routePath: '/matches/:matchId' };

  it('MatchReview: offers a retry on a server error', async () => {
    let healthy = false;
    mockFetchRoutes({ ...ok, 'GET /api/matches/match-1': () => (healthy ? ok['GET /api/matches/match-1'] : fail()()) });
    renderWithProviders(<MatchReview />, { auth: player(), ...review });
    const retry = await screen.findByRole('button', { name: 'Try again' });
    healthy = true;
    await userEvent.click(retry);
    expect(await screen.findByText('No answer review is available for this match.')).toBeInTheDocument();
  });

  it.each([403, 404])('MatchReview: no retry for a %i', async (status) => {
    mockFetchRoutes({ ...ok, 'GET /api/matches/match-1': fail(status) });
    renderWithProviders(<MatchReview />, { auth: player(), ...review });
    expect(await screen.findByRole('link', { name: 'Back to history' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('Lobby: shows that categories are loading', async () => {
    mockFetchRoutes({ 'GET /api/categories': () => new Promise(() => {}) });
    renderWithProviders(<Lobby />, { auth: player() });
    expect(await screen.findByText('Loading categories…')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /Category/ })).toBeDisabled();
  });

  it('Lobby: a failed category list leaves quick match usable and can be retried', async () => {
    let healthy = false;
    mockFetchRoutes({ 'GET /api/categories': () => (healthy ? ok['GET /api/categories'] : fail()()) });
    renderWithProviders(<Lobby />, { auth: player() });
    expect(await screen.findByText('Boom')).toBeInTheDocument();
    expect(screen.getByTestId('button-find-match')).toBeEnabled();
    healthy = true;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(screen.getByRole('combobox', { name: /Category/ })).getByRole('option', { name: 'Logic' })).toBeInTheDocument());
  });
});
