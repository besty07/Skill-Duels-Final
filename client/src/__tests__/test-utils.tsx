/**
 * Shared render helpers for component tests.
 *
 * `renderWithProviders` wraps a UI under the same provider stack the app uses
 * (router, react-query, auth, toasts) but with every external dependency
 * controllable from the test: auth state is injected via AuthProvider's
 * `initialState`, the socket context is replaced by a stub value, and
 * react-query retries are disabled so failures surface immediately.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderOptions } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { MemoryRouter, Route, Routes, type MemoryRouterProps } from 'react-router-dom';
import { vi } from 'vitest';
import { expect } from 'vitest';
import { setToken } from '@/api/http';
import { AuthProvider, type AuthState } from '@/context/AuthContext';
import { SocketContext, type ConnectionStatus, type SocketContextValue } from '@/context/SocketContext';
import { ThemeProvider } from '@/context/ThemeContext';
import { ToastProvider } from '@/context/ToastContext';
import type { Badge, LeaderboardEntry, MatchResult, MatchResultPlayer, MatchState, Tier, User, UserStats, WeeklyEntry } from '@/types';

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

export function makeStats(overrides: Partial<UserStats> = {}): UserStats {
  return {
    matchesPlayed: 10,
    wins: 6,
    losses: 3,
    draws: 1,
    correctAnswers: 40,
    questionsAnswered: 50,
    currentWinStreak: 2,
    bestWinStreak: 4,
    dailyStreak: 3,
    lastPlayedAt: 1_700_000_000_000,
    ...overrides,
  };
}

export function makeUser(overrides: Partial<User> = {}): User {
  const xp = overrides.xp ?? 1_200;
  return {
    id: 'user-1',
    username: 'ada',
    email: 'ada@example.com',
    role: 'player',
    xp,
    rank: { tier: 'Silver', position: 7, nextTier: 'Gold', nextTierXp: 1_500 },
    badges: [],
    stats: makeStats(),
    createdAt: 1_690_000_000_000,
    ...overrides,
  };
}

export function makeAdmin(overrides: Partial<User> = {}): User {
  return makeUser({ id: 'admin-1', username: 'root', role: 'admin', ...overrides });
}

export function makeBadge(overrides: Partial<Badge> = {}): Badge {
  return { key: 'first-win', name: 'First Blood', description: 'Win your first duel', icon: 'trophy', earnedAt: 1_700_000_000_000, ...overrides };
}

export function makeLeaderboardEntry(overrides: Partial<LeaderboardEntry> = {}): LeaderboardEntry {
  return { position: 1, userId: 'user-1', username: 'ada', xp: 1_200, tier: 'Silver' as Tier, wins: 6, matchesPlayed: 10, ...overrides };
}

export function makeWeeklyEntry(overrides: Partial<WeeklyEntry> = {}): WeeklyEntry {
  return { position: 1, userId: 'user-1', username: 'ada', xpEarned: 300, matchesPlayed: 4, wins: 3, ...overrides };
}

export function makeResultPlayer(overrides: Partial<MatchResultPlayer> & { userId: string }): MatchResultPlayer {
  return {
    username: overrides.userId,
    score: 0,
    correctCount: 0,
    outcome: 'loss',
    xpEarned: 0,
    xpBefore: 0,
    xpAfter: 0,
    tierBefore: 'Bronze',
    tierAfter: 'Bronze',
    xpBreakdown: [],
    newBadges: [],
    ...overrides,
  };
}

export function makeMatchResult(overrides: Partial<MatchResult> = {}): MatchResult {
  return {
    winnerId: 'user-1',
    draw: false,
    endReason: 'completed',
    finishedAt: 1_700_000_100_000,
    players: [
      makeResultPlayer({
        userId: 'user-1',
        username: 'ada',
        score: 420,
        correctCount: 4,
        outcome: 'win',
        xpEarned: 80,
        xpBefore: 1_200,
        xpAfter: 1_280,
        tierBefore: 'Silver',
        tierAfter: 'Silver',
        xpBreakdown: [
          { key: 'base', label: 'Correct answers', xp: 40 },
          { key: 'win', label: 'Victory bonus', xp: 40 },
        ],
      }),
      makeResultPlayer({
        userId: 'user-2',
        username: 'bob',
        score: 210,
        correctCount: 2,
        outcome: 'loss',
        xpEarned: 20,
        xpBefore: 600,
        xpAfter: 620,
        tierBefore: 'Silver',
        tierAfter: 'Silver',
        xpBreakdown: [{ key: 'base', label: 'Correct answers', xp: 20 }],
      }),
    ],
    ...overrides,
  };
}

export function makeMatchState(overrides: Partial<MatchState> = {}): MatchState {
  const now = 1_700_000_000_000;
  return {
    matchId: 'match-1',
    status: 'active',
    phase: 'question',
    category: { id: 'cat-1', name: 'Logic' },
    questionCount: 5,
    questionIndex: 0,
    serverTime: now,
    phaseStartedAt: now,
    phaseEndsAt: now + 15_000,
    players: [
      { userId: 'user-1', username: 'ada', xp: 1_200, tier: 'Silver', score: 0, correctCount: 0, connected: true, answeredCurrent: false },
      { userId: 'user-2', username: 'bob', xp: 600, tier: 'Silver', score: 0, correctCount: 0, connected: true, answeredCurrent: false },
    ],
    question: {
      index: 0,
      text: 'Which number comes next: 2, 4, 8, 16, ?',
      options: ['18', '24', '32', '64'],
      difficulty: 'easy',
      timeLimitMs: 15_000,
      startedAt: now,
      endsAt: now + 15_000,
    },
    myAnswer: null,
    reveal: null,
    result: null,
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* Socket context stub                                                 */
/* ------------------------------------------------------------------ */

export function makeSocketContext(overrides: Partial<SocketContextValue> = {}): SocketContextValue {
  return {
    socket: null,
    status: 'connected' as ConnectionStatus,
    attempts: 0,
    session: null,
    activeMatchId: null,
    queue: null,
    room: null,
    joinQueue: vi.fn(async () => ({ status: 'queued' as const })),
    leaveQueue: vi.fn(async () => {}),
    createRoom: vi.fn(async () => ({ code: 'ABCD', categoryId: null })),
    joinRoom: vi.fn(async () => ({ matchId: 'match-1' })),
    cancelRoom: vi.fn(async () => {}),
    clearActiveMatch: vi.fn(),
    reconnectNow: vi.fn(),
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* Render helper                                                       */
/* ------------------------------------------------------------------ */

export interface ProviderOptions {
  /** Auth state injected into AuthProvider (skips network hydration). Defaults to anonymous. */
  auth?: Partial<AuthState>;
  /** Replace the socket context. Pass `null` to render without a SocketProvider at all. */
  socket?: Partial<SocketContextValue> | null;
  /** Router initial entries (defaults to ['/']). */
  routerProps?: MemoryRouterProps;
  /** Render inside a <Route path=...> so `useParams` works. */
  routePath?: string;
  queryClient?: QueryClient;
}

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });
}

export function renderWithProviders(
  ui: ReactElement,
  { auth, socket, routerProps, routePath, queryClient, ...renderOptions }: ProviderOptions & Omit<RenderOptions, 'wrapper'> = {},
) {
  const client = queryClient ?? createTestQueryClient();
  const socketValue = socket === null ? null : makeSocketContext(socket ?? {});
  const authState: Partial<AuthState> = auth ?? { status: 'anonymous', user: null, token: null };
  // In the real app the token always lives in storage (that is where the HTTP
  // layer reads it); mirror that so mocked requests carry the Authorization header.
  setToken(authState.token ?? null);

  function Wrapper({ children }: { children: ReactNode }) {
    let tree: ReactNode = children;
    if (routePath) {
      tree = (
        <Routes>
          <Route path={routePath} element={children} />
        </Routes>
      );
    }
    if (socketValue) tree = <SocketContext.Provider value={socketValue}>{tree}</SocketContext.Provider>;
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter {...routerProps}>
          <ThemeProvider>
            <AuthProvider initialState={authState}>
              <ToastProvider>{tree}</ToastProvider>
            </AuthProvider>
          </ThemeProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  }

  return { ...render(ui, { wrapper: Wrapper, ...renderOptions }), queryClient: client, socketValue };
}

/** Convenience: an authenticated player session. */
export function authedAs(user: User = makeUser()): Partial<AuthState> {
  return { status: 'authenticated', user, token: 'test-token' };
}

/** Build a Response for a mocked fetch. */
export function jsonResponse(body: unknown, init: { status?: number; statusText?: string } = {}): Response {
  const status = init.status ?? 200;
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    statusText: init.statusText ?? '',
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Install a fetch mock that routes by `METHOD /path` (query string ignored).
 * Unmatched requests reject so tests fail loudly instead of hanging.
 */
export function mockFetchRoutes(routes: Record<string, unknown | ((init: RequestInit | undefined, url: string) => unknown)>) {
  const calls: Array<{ method: string; url: string; body: unknown }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = url.split('?')[0];
    const key = `${method} ${path}`;
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const handler = routes[key];
    if (handler === undefined) {
      return new Response(JSON.stringify({ error: { code: 'NOT_MOCKED', message: `No mock for ${key}` } }), { status: 599 });
    }
    const out = typeof handler === 'function' ? await (handler as (i: RequestInit | undefined, u: string) => unknown)(init, url) : handler;
    if (out instanceof Response) return out;
    return jsonResponse(out);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, calls };
}

/* ------------------------------------------------------------------ */
/* Interaction-state assertions                                        */
/* ------------------------------------------------------------------ */

/**
 * The UI keeps "locked" controls focusable (aria-disabled) rather than using
 * the native `disabled` attribute, so focus never falls to <body> mid-match.
 * jest-dom's toBeDisabled() only sees the native attribute; these accept both.
 */
export function expectInert(el: HTMLElement) {
  const inert = (el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true';
  expect(inert, `expected ${el.outerHTML.slice(0, 80)} to be disabled or aria-disabled`).toBe(true);
}

export function expectActive(el: HTMLElement) {
  expect((el as HTMLButtonElement).disabled).toBe(false);
  expect(el).not.toHaveAttribute('aria-disabled', 'true');
}
