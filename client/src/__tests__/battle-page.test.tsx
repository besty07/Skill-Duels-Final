/**
 * Integration tests for pages/Battle.tsx — the live duel screen (FR-03, FR-04, FR-05, AC-02, AC-03, AC-04, NFR-04).
 *
 * `useMatch` is mocked (it has its own unit tests) so each test controls the
 * exact match state the page renders. Timer behaviour uses fake timers.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UseMatchResult } from '@/hooks/useMatch';
import { Battle } from '@/pages/Battle';
import type { MatchState } from '@/types';
import { authedAs, createTestQueryClient, expectActive, expectInert, jsonResponse, makeMatchResult, makeMatchState, makeUser, mockFetchRoutes, renderWithProviders } from './test-utils';
import type { QueryClient } from '@tanstack/react-query';

// A plain closure rather than a vi.fn() so mockReset()/restoreAllMocks() can never
// leave the page without a return value mid-flush; `useMatchSpy` only records calls.
const { matchStub, useMatchSpy } = vi.hoisted(() => ({
  matchStub: { current: null as unknown },
  useMatchSpy: vi.fn(),
}));

vi.mock('@/hooks/useMatch', () => ({
  useMatch: (...args: unknown[]) => {
    useMatchSpy(...args);
    return matchStub.current;
  },
}));
vi.mock('@/lib/socket', () => ({
  resetSocket: vi.fn(),
  getSocket: vi.fn(),
  connectSocket: vi.fn(),
  disconnectSocket: vi.fn(),
  emitWithAck: vi.fn(),
  isSocketError: () => false,
}));

const T0 = 1_700_000_000_000;
const me = makeUser({ id: 'user-1', username: 'ada' });

/** Dispatch a document-level keydown (the Battle page listens on `document`). */
function pressKey(key: string, target: EventTarget = document) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
}

/**
 * NOTE: @testing-library/user-event stalls under vitest fake timers, so tests
 * that need the Timer use `fireEvent`/`pressKey`; tests that do not need the
 * clock (error screens, finished phase, forfeit dialog) switch to real timers
 * in their own `beforeEach` and use user-event normally.
 */

function matchHook(overrides: Partial<UseMatchResult> = {}): UseMatchResult {
  const state = overrides.state === undefined ? makeMatchState() : overrides.state;
  const players = state?.players ?? [];
  return {
    state,
    loadStatus: 'ready',
    loadError: null,
    me: players.find((p) => p.userId === 'user-1'),
    opponent: players.find((p) => p.userId !== 'user-1'),
    result: state?.result ?? null,
    pendingOption: null,
    feedback: null,
    notice: null,
    answer: vi.fn(async () => {}),
    leave: vi.fn(async () => {}),
    rejoin: vi.fn(),
    leaving: false,
    ...overrides,
  };
}

function renderBattle(
  hook: UseMatchResult,
  {
    connection = 'connected' as const,
    clearActiveMatch = vi.fn(),
    queryClient,
  }: { connection?: 'connected' | 'connecting' | 'reconnecting' | 'offline' | 'unauthorized'; clearActiveMatch?: ReturnType<typeof vi.fn>; queryClient?: QueryClient } = {},
) {
  matchStub.current = hook;
  const utils = renderWithProviders(<Battle />, {
    auth: authedAs(me),
    socket: { status: connection, clearActiveMatch },
    routerProps: { initialEntries: ['/battle/match-1'] },
    routePath: '/battle/:matchId',
    queryClient,
  });
  return { ...utils, hook, clearActiveMatch };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  useMatchSpy.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Battle — loading and error screens', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('passes the route param to useMatch', () => {
    renderBattle(matchHook({ state: null, loadStatus: 'joining' }));
    expect(useMatchSpy).toHaveBeenCalledWith('match-1');
  });

  it('shows a joining status while there is no state and the socket is connected', () => {
    renderBattle(matchHook({ state: null, loadStatus: 'joining' }));
    expect(screen.getByRole('status')).toHaveTextContent('Joining the duel…');
  });

  it('shows a connecting status when the socket is not yet connected', () => {
    renderBattle(matchHook({ state: null, loadStatus: 'joining' }), { connection: 'connecting' });
    expect(screen.getByRole('status')).toHaveTextContent('Connecting…');
    expect(screen.getByText(/Your match keeps running on the server/)).toBeInTheDocument();
  });

  it('renders 404 / 403 / error screens with a way out', async () => {
    const user = userEvent.setup();
    const { unmount } = renderBattle(matchHook({ state: null, loadStatus: 'not_found' }));
    expect(screen.getByText('404')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Duel not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Find a new duel' })).toHaveAttribute('href', '/play');
    unmount();

    const second = renderBattle(matchHook({ state: null, loadStatus: 'forbidden' }));
    expect(screen.getByText('403')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Not your duel' })).toBeInTheDocument();
    second.unmount();

    const rejoin = vi.fn();
    renderBattle(matchHook({ state: null, loadStatus: 'error', loadError: 'Server hiccup', rejoin }));
    expect(screen.getByText('ERR')).toBeInTheDocument();
    expect(screen.getByText('Server hiccup')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(rejoin).toHaveBeenCalledTimes(1);
  });
});

describe('Battle — countdown phase', () => {
  it('shows the pre-match countdown and both avatars', () => {
    const state = makeMatchState({ phase: 'countdown', questionIndex: -1, phaseStartedAt: T0, phaseEndsAt: T0 + 3_000, question: null });
    renderBattle(matchHook({ state }));
    expect(screen.getByTestId('text-countdown')).toHaveTextContent('3');
    expect(screen.getByText('Starting')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByTestId('text-countdown')).toHaveTextContent('Go');
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
  });
});

describe('Battle — question phase', () => {
  it('renders the header, score bar, timer and question card', () => {
    renderBattle(matchHook());
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Duel in Logic');
    expect(screen.getByText('Question 1 of 5', { selector: '.muted' })).toBeInTheDocument();
    expect(screen.getByTestId('score-me')).toBeInTheDocument();
    expect(screen.getByRole('timer', { name: 'Question timer' })).toBeInTheDocument();
    expect(screen.getByTestId('text-question')).toBeInTheDocument();
    expect(screen.getByText('Answer before the ring runs out')).toBeInTheDocument();
    expect(screen.getByTestId('button-forfeit')).toBeInTheDocument();
    expect(document.title).toBe('Duel · Logic · SkillDuels');
  });

  it('answers via keyboard digits 1–N and ignores out-of-range keys', () => {
    const { hook } = renderBattle(matchHook());
    pressKey('3');
    expect(hook.answer).toHaveBeenCalledWith(2);

    pressKey('5'); // only 4 options
    pressKey('0');
    pressKey('a');
    expect(hook.answer).toHaveBeenCalledTimes(1);
  });

  it('does not treat digits typed into an input as answers', () => {
    const { hook, container } = renderBattle(matchHook());
    const input = document.createElement('input');
    container.appendChild(input);
    input.focus();
    pressKey('1', input);
    expect(hook.answer).not.toHaveBeenCalled();
  });

  it('ignores keyboard answers once feedback exists or an answer is pending', () => {
    const { unmount, hook } = renderBattle(matchHook({ feedback: { accepted: true, correct: true, points: 100, optionIndex: 0 } }));
    pressKey('2');
    expect(hook.answer).not.toHaveBeenCalled();
    unmount();

    const second = renderBattle(matchHook({ pendingOption: 1 }));
    pressKey('2');
    expect(second.hook.answer).not.toHaveBeenCalled();
  });

  it('clicking an option calls answer()', () => {
    const { hook } = renderBattle(matchHook());
    fireEvent.click(screen.getByTestId('option-1'));
    expect(hook.answer).toHaveBeenCalledWith(1);
  });

  it('locks the options and keyboard when the timer hits zero (AC-03)', () => {
    const { hook } = renderBattle(matchHook());
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(screen.getByText('Closing question…')).toBeInTheDocument();
    expect(screen.getByText('Time is up for this question.')).toBeInTheDocument();
    screen.getAllByTestId(/option-\d/).forEach((b) => expectInert(b));
    pressKey('1');
    expect(hook.answer).not.toHaveBeenCalled();
  });

  it('unlocks again when the next question arrives', () => {
    const { rerender } = renderBattle(matchHook());
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(screen.getByText('Closing question…')).toBeInTheDocument();

    const now = Date.now();
    const next = makeMatchState({ questionIndex: 1, phaseStartedAt: now, phaseEndsAt: now + 15_000, question: { ...makeMatchState().question!, index: 1, text: 'Q2', startedAt: now, endsAt: now + 15_000 } });
    matchStub.current = matchHook({ state: next });
    rerender(<Battle />);
    expect(screen.getByTestId('text-question')).toHaveTextContent('Q2');
    expect(screen.getByText('Answer before the ring runs out')).toBeInTheDocument();
    screen.getAllByTestId(/option-\d/).forEach((b) => expectActive(b));
  });

  it('shows the connection-lost alert and locks answers while disconnected (NFR-04)', () => {
    const { hook } = renderBattle(matchHook(), { connection: 'reconnecting' });
    expect(screen.getByRole('alert')).toHaveTextContent(/Connection lost — reconnecting/);
    screen.getAllByTestId(/option-\d/).forEach((b) => expectInert(b));
    pressKey('1');
    expect(hook.answer).not.toHaveBeenCalled();
  });

  it('warns when the opponent drops but keeps my options enabled', () => {
    const state = makeMatchState();
    state.players[1] = { ...state.players[1], connected: false };
    renderBattle(matchHook({ state }));
    expect(screen.getByText(/bob lost connection/)).toBeInTheDocument();
    expect(screen.getByText(/The clock keeps running/)).toBeInTheDocument();
    screen.getAllByTestId(/option-\d/).forEach((b) => expectActive(b));
  });

  it('surfaces transient notices from the hook', () => {
    renderBattle(matchHook({ notice: 'Too late — that question just closed.' }));
    expect(screen.getByText('Too late — that question just closed.')).toBeInTheDocument();
  });

  it('announces live score changes politely after a short debounce (AC-02)', () => {
    const state = makeMatchState();
    state.players[0] = { ...state.players[0], score: 120 };
    state.players[1] = { ...state.players[1], score: 90 };
    renderBattle(matchHook({ state }));
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByText('Score: you 120, bob 90.')).toBeInTheDocument();
  });
});

describe('Battle — reveal phase', () => {
  function revealState(questionIndex = 0, questionCount = 5): MatchState {
    const base = makeMatchState({ phase: 'reveal', questionIndex, questionCount, phaseStartedAt: T0, phaseEndsAt: T0 + 3_000 });
    return {
      ...base,
      myAnswer: { optionIndex: 2, correct: true, points: 110, timeMs: 2_000 },
      reveal: {
        correctIndex: 2,
        explanation: 'Powers of two.',
        answers: {
          'user-1': { optionIndex: 2, correct: true, points: 110, timeMs: 2_000 },
          'user-2': { optionIndex: 0, correct: false, points: 0, timeMs: 3_000 },
        },
      },
    };
  }

  it('shows the reveal with the "next question" countdown and both picks', () => {
    renderBattle(matchHook({ state: revealState() }));
    expect(screen.getByText(/Next question in 3s/)).toBeInTheDocument();
    expect(screen.getByRole('timer', { name: 'Reveal timer' })).toBeInTheDocument();
    expect(screen.getByTestId('option-2')).toHaveClass('is-correct');
    expect(screen.getByText('you')).toBeInTheDocument();
    expect(screen.getByText('opp')).toBeInTheDocument();
    expect(screen.getByText('Powers of two.')).toBeInTheDocument();
    expect(screen.getByText(/Correct — \+110 points/)).toBeInTheDocument();
    screen.getAllByTestId(/option-\d/).forEach((b) => expectInert(b));
  });

  it('says "Final results" on the last question', () => {
    renderBattle(matchHook({ state: revealState(4, 5) }));
    expect(screen.getByText(/Final results in 3s/)).toBeInTheDocument();
  });
});

describe('Battle — finished', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('renders the result panel, refreshes the user, clears the active match and invalidates caches (AC-04)', async () => {
    const { calls } = mockFetchRoutes({ 'GET /api/auth/me': { user: makeUser({ id: 'user-1', xp: 1_280 }) } });
    const result = makeMatchResult();
    const state = makeMatchState({ status: 'finished', phase: 'finished', phaseEndsAt: null, result });
    const clearActiveMatch = vi.fn();
    const queryClient = createTestQueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    renderBattle(matchHook({ state, result }), { clearActiveMatch, queryClient });

    expect(screen.getByTestId('result-panel')).toBeInTheDocument();
    expect(screen.getByTestId('text-outcome')).toHaveTextContent('You won the duel');
    expect(screen.getByText('Finished')).toBeInTheDocument();
    expect(screen.queryByTestId('button-forfeit')).not.toBeInTheDocument();
    expect(document.title).toBe('Result · SkillDuels');

    expect(clearActiveMatch).toHaveBeenCalledWith('match-1');
    await waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    await act(async () => {});
    const keys = invalidate.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
    expect(keys).toEqual(expect.arrayContaining([JSON.stringify(['profile']), JSON.stringify(['leaderboard']), JSON.stringify(['matches', 'match-1'])]));
  });

  it('shows a finalising state when finished but the result has not arrived', () => {
    const state = makeMatchState({ status: 'finished', phase: 'finished', phaseEndsAt: null, result: null });
    renderBattle(matchHook({ state, result: null }));
    const finalising = screen.getByText(/Finalising the result…/);
    expect(finalising.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByTestId('result-panel')).not.toBeInTheDocument();
  });

  it('does not show the disconnected alert once the match is over', async () => {
    const result = makeMatchResult();
    const state = makeMatchState({ status: 'finished', phase: 'finished', phaseEndsAt: null, result });
    const { calls } = mockFetchRoutes({ 'GET /api/auth/me': { user: me } });
    renderBattle(matchHook({ state, result }), { connection: 'reconnecting' });
    expect(screen.queryByText(/Connection lost/)).not.toBeInTheDocument();
    // Let the post-match profile refresh settle inside the test boundary.
    await waitFor(() => expect(calls.some((c) => c.url === '/api/auth/me')).toBe(true));
    await act(async () => {});
  });
});

describe('Battle — forfeit dialog', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('opens a labelled modal, confirms via leave(), and closes', async () => {
    const user = userEvent.setup();
    const { hook } = renderBattle(matchHook());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('button-forfeit'));
    const dialog = screen.getByRole('dialog', { name: 'Forfeit this duel?' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByText(/Leaving now counts as a loss/)).toBeInTheDocument();

    await user.click(screen.getByTestId('button-confirm-forfeit'));
    expect(hook.leave).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('"Keep playing" and Escape both dismiss without leaving', async () => {
    const user = userEvent.setup();
    const { hook } = renderBattle(matchHook());
    await user.click(screen.getByTestId('button-forfeit'));
    await user.click(screen.getByRole('button', { name: 'Keep playing' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('button-forfeit'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(hook.leave).not.toHaveBeenCalled();
  });

  it('locks the dialog while leaving is in flight', async () => {
    const user = userEvent.setup();
    const { rerender } = renderBattle(matchHook());
    await user.click(screen.getByTestId('button-forfeit'));

    matchStub.current = matchHook({ leaving: true });
    rerender(<Battle />);
    const confirm = screen.getByTestId('button-confirm-forfeit');
    expectInert(confirm);
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Keep playing' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Close dialog' })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('Battle — result handling guard', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('runs the result side-effects (profile refresh, cache invalidation) only once per match across re-renders', async () => {
    const { calls } = mockFetchRoutes({ 'GET /api/auth/me': () => jsonResponse({ user: me }) });
    const result = makeMatchResult();
    const state = makeMatchState({ status: 'finished', phase: 'finished', phaseEndsAt: null, result });
    const queryClient = createTestQueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const clearActiveMatch = vi.fn();
    const { rerender } = renderBattle(matchHook({ state, result }), { clearActiveMatch, queryClient });
    rerender(<Battle />);
    rerender(<Battle />);
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/auth/me')).toHaveLength(1));
    await act(async () => {});
    expect(invalidate.mock.calls.filter((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['profile']))).toHaveLength(1);
    // The active-match flag is cleared from more than one effect by design; it must be idempotent and always target this match.
    expect(clearActiveMatch).toHaveBeenCalled();
    clearActiveMatch.mock.calls.forEach((c) => expect(c[0]).toBe('match-1'));
  });
});
