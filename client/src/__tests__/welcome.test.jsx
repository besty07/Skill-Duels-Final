/**
 * First-time welcome flow: three steps ending in a first duel, shown once to new players.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { App } from '@/App';
import { Dashboard } from '@/pages/Dashboard';
import { Welcome } from '@/pages/Welcome';
import { authedAs, jsonResponse, makeUser, mockFetchRoutes, renderWithProviders } from './test-utils';

const categories = {
  categories: [
    { id: 'cat-1', name: 'Logic', slug: 'logic', description: '', icon: '', isActive: true, questionCount: 5 },
    { id: 'cat-2', name: 'Empty', slug: 'empty', description: '', icon: '', isActive: true, questionCount: 0 },
  ],
};
const newcomer = () => makeUser({ onboardingPending: true });
const routes = (overrides = {}) => ({
  'GET /api/categories': categories,
  'GET /api/profile': { user: newcomer(), weekly: null, recentMatches: [] },
  'GET /api/leaderboard/global': { entries: [], page: 1, limit: 50, total: 0, me: null },
  'POST /api/profile/onboarding': () => new Response(null, { status: 204 }),
  ...overrides,
});

function Where() {
  return <p>at {useLocation().pathname}</p>;
}

const mount = (path, user = newcomer()) =>
  renderWithProviders(
    <Routes>
      <Route path="/welcome" element={<Welcome />} />
      <Route path="/dashboard" element={<><Dashboard /><Where /></>} />
      <Route path="*" element={<Where />} />
    </Routes>,
    { auth: authedAs(user), routerProps: { initialEntries: [path] } },
  );

const heading = (name) => screen.getByRole('heading', { level: 1, name });
const click = (name) => userEvent.click(screen.getByRole('button', { name }));
const saves = (calls) => calls.filter((c) => c.method === 'POST' && c.url === '/api/profile/onboarding');

describe('who sees the welcome flow', () => {
  it('sends a new player from the dashboard to /welcome (through the real routes)', async () => {
    mockFetchRoutes(routes());
    renderWithProviders(<App />, { auth: authedAs(newcomer()), routerProps: { initialEntries: ['/dashboard'] } });
    expect(await screen.findByRole('heading', { level: 1, name: 'How a duel works' })).toBeInTheDocument();
  });

  it.each([false, undefined])('leaves a player with onboardingPending %s on the dashboard', async (flag) => {
    const user = makeUser({ onboardingPending: flag });
    mockFetchRoutes(routes({ 'GET /api/profile': { user, weekly: null, recentMatches: [] } }));
    mount('/dashboard', user);
    expect(await screen.findByText('at /dashboard')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'How a duel works' })).not.toBeInTheDocument();
  });

  it('redirects away from /welcome when onboarding is done', async () => {
    const user = makeUser({ onboardingPending: false });
    mockFetchRoutes(routes({ 'GET /api/profile': { user, weekly: null, recentMatches: [] } }));
    mount('/welcome', user);
    expect(await screen.findByText('at /dashboard')).toBeInTheDocument();
  });
});

describe('moving through the steps', () => {
  it('goes forward and back, focusing each heading', async () => {
    mockFetchRoutes(routes());
    mount('/welcome');
    expect(document.title).toBe('Welcome · SkillDuels');
    expect(screen.getByText('Step 1 of 3')).toBeInTheDocument();
    expect(screen.getByText('Two players answer the same timed questions. Each correct answer earns 100 points, plus up to 50 for speed.')).toBeInTheDocument();
    expect(heading('How a duel works')).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();

    await click('Next');
    expect(screen.getByText('Step 2 of 3')).toBeInTheDocument();
    expect(heading('How you progress')).toHaveFocus();
    expect(screen.getByText('A win earns 50 XP, a draw 30 and a loss 15, plus 10 for every correct answer. XP moves you up the rank tiers, and achievements unlock badges.')).toBeInTheDocument();

    await click('Next');
    expect(heading('Pick your ground')).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
    expect(await screen.findByRole('option', { name: /Empty/ })).toBeDisabled();

    await click('Back');
    expect(heading('How you progress')).toHaveFocus();
  });
});

describe('finishing', () => {
  const toLastStep = async () => {
    await click('Next');
    await click('Next');
  };

  it('saves once and opens the lobby with the chosen category', async () => {
    const { calls } = mockFetchRoutes(routes());
    mount('/welcome');
    await toLastStep();
    await screen.findByRole('option', { name: 'Logic' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Category/ }), 'cat-1');
    await click('Find my first duel');
    expect(await screen.findByText('at /play/cat-1')).toBeInTheDocument();
    expect(saves(calls)).toHaveLength(1);
  });

  it('opens the lobby for any category by default', async () => {
    mockFetchRoutes(routes());
    mount('/welcome');
    await toLastStep();
    await click('Find my first duel');
    expect(await screen.findByText('at /play')).toBeInTheDocument();
  });

  it.each([0, 1, 2])('Skip on step index %i saves once and opens the dashboard', async (index) => {
    const { calls } = mockFetchRoutes(routes());
    mount('/welcome');
    for (let i = 0; i < index; i += 1) await click('Next');
    await click('Skip');
    expect(await screen.findByText('at /dashboard')).toBeInTheDocument();
    expect(saves(calls)).toHaveLength(1);
  });

  it('proceeds when saving fails, and does not bounce back after the profile says pending', async () => {
    const { calls } = mockFetchRoutes(
      routes({ 'POST /api/profile/onboarding': () => jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Boom' } }, { status: 500 }) }),
    );
    mount('/welcome');
    await click('Skip');
    expect(await screen.findByText('at /dashboard')).toBeInTheDocument();
    // The profile response still says onboardingPending: true; give it time to be merged.
    await waitFor(() => expect(calls.some((c) => c.url === '/api/profile')).toBe(true));
    expect(await screen.findByRole('heading', { name: 'No duels yet' })).toBeInTheDocument();
    expect(screen.getByText('at /dashboard')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'How a duel works' })).not.toBeInTheDocument();
  });

  it('still lets the player continue when the category list fails', async () => {
    mockFetchRoutes(routes({ 'GET /api/categories': () => jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Boom' } }, { status: 500 }) }));
    mount('/welcome');
    await toLastStep();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Find my first duel' })).toBeEnabled();
  });
});
