/**
 * Ordering problems around sign-out: late replies, tabs holding an old token, refused socket handshakes.
 */
import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { SocketProvider } from '@/context/SocketContext';
import { ErrorState } from '@/components/ui/ErrorState';
import { TOKEN_KEY } from '@/lib/storage';
import { jsonResponse, makeUser, mockFetchRoutes } from './test-utils';

const fake = vi.hoisted(() => {
  const handlers = new Map();
  return {
    handlers,
    connected: false,
    on: (event, fn) => handlers.set(event, fn),
    off: (event) => handlers.delete(event),
    connect: vi.fn(),
    disconnect: vi.fn(),
    fire: (event, payload) => handlers.get(event)?.(payload),
  };
});

vi.mock('@/lib/socket', () => ({
  getSocket: () => fake,
  connectSocket: vi.fn(() => fake),
  resetSocket: vi.fn(),
  disconnectSocket: vi.fn(),
  emitWithAck: vi.fn(),
  isSocketError: () => false,
}));

const user = makeUser();
const unauthorized = () => jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token' } }, { status: 401 });
const noContent = () => new Response(null, { status: 204 });
const wrapper = ({ children }) => <AuthProvider initialState={{ user, token: 'jwt' }}>{children}</AuthProvider>;

/** A response the test releases when it chooses. */
function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem(TOKEN_KEY, 'jwt');
  fake.handlers.clear();
  fake.connect.mockClear();
});

describe('late replies', () => {
  it('a profile reply arriving after sign-out does not sign the user back in', async () => {
    const me = deferred();
    mockFetchRoutes({ 'GET /api/auth/me': () => me.promise, 'POST /api/auth/logout': noContent });
    const { result } = renderHook(() => useAuth(), { wrapper });
    let pending;
    act(() => {
      pending = result.current.refreshUser();
    });
    act(() => {
      result.current.logout();
    });
    await act(async () => {
      me.resolve(jsonResponse({ user }));
      await pending;
    });
    expect(result.current.status).toBe('anonymous');
    expect(result.current.user).toBeNull();
  });

  it('a 401 for an old token does not remove a newer sign-in', async () => {
    const old = deferred();
    mockFetchRoutes({ 'GET /api/profile': () => old.promise });
    const { result } = renderHook(() => useAuth(), { wrapper });
    const { http } = await import('@/api/http');
    let pending;
    act(() => {
      pending = http.get('/api/profile').catch(() => {});
    });
    window.localStorage.setItem(TOKEN_KEY, 'newer');
    await act(async () => {
      old.resolve(unauthorized());
      await pending;
    });
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe('newer');
    expect(result.current.status).toBe('authenticated');
  });
});

describe('a tab holding an old token', () => {
  it('signing out there leaves the newer account signed in', async () => {
    const { calls } = mockFetchRoutes({ 'POST /api/auth/logout': noContent });
    const { result } = renderHook(() => useAuth(), { wrapper });
    window.localStorage.setItem(TOKEN_KEY, 'someone-else');
    await act(async () => {
      result.current.logout();
    });
    expect(result.current.status).toBe('anonymous');
    expect(calls).toHaveLength(0);
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe('someone-else');
  });

  it('after refreshing to the newer account, signing out ends that session', async () => {
    const { calls } = mockFetchRoutes({ 'GET /api/auth/me': { user }, 'POST /api/auth/logout': noContent });
    const { result } = renderHook(() => useAuth(), { wrapper });
    window.localStorage.setItem(TOKEN_KEY, 'newer');
    await act(async () => {
      await result.current.refreshUser();
    });
    expect(result.current.token).toBe('newer');
    await act(async () => {
      result.current.logout();
    });
    expect(calls.map((c) => c.url)).toEqual(['/api/auth/me', '/api/auth/logout']);
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
  });
});

describe('refused socket handshake with a valid session', () => {
  afterEach(() => vi.useRealTimers());

  const refuse = () =>
    act(async () => {
      fake.fire('connect_error', new Error('UNAUTHORIZED'));
      await vi.advanceTimersByTimeAsync(10_000);
    });
  const mount = () =>
    render(
      <AuthProvider initialState={{ user, token: 'jwt' }}>
        <SocketProvider>
          <p>app</p>
        </SocketProvider>
      </AuthProvider>,
    );

  it('reconnects, but gives up after three refusals in a row', async () => {
    vi.useFakeTimers();
    mockFetchRoutes({ 'GET /api/auth/me': () => jsonResponse({ user }) });
    mount();
    await refuse();
    expect(fake.connect).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 4; i += 1) await refuse();
    expect(fake.connect).toHaveBeenCalledTimes(3);
  });

  it('starts counting again after a successful connection', async () => {
    vi.useFakeTimers();
    mockFetchRoutes({ 'GET /api/auth/me': () => jsonResponse({ user }) });
    mount();
    for (let i = 0; i < 3; i += 1) await refuse();
    await act(async () => fake.fire('connect'));
    await refuse();
    expect(fake.connect).toHaveBeenCalledTimes(4);
  });
});

describe('Try again keeps keyboard focus', () => {
  it('moves focus to the main region, which survives the retry', async () => {
    const onRetry = vi.fn();
    render(
      <main id="main" tabIndex={-1}>
        <ErrorState error={new Error('Boom')} onRetry={onRetry} />
      </main>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('main')).toHaveFocus();
  });
});
