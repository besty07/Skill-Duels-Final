/**
 * Session handling: server-side sign-out, restoring a saved session, remote sign-out and cache clearing.
 */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { SocketProvider } from '@/context/SocketContext';
import { RedirectIfAuthed, RequireAdmin, RequireAuth } from '@/components/layout/Guards';
import { SessionCacheReset } from '@/components/layout/SessionCacheReset';
import { TOKEN_KEY } from '@/lib/storage';
import { createTestQueryClient, jsonResponse, makeUser, mockFetchRoutes, renderWithProviders } from './test-utils';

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

const unauthorized = () => jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token' } }, { status: 401 });
const noContent = () => new Response(null, { status: 204 });
const user = makeUser();
const signedIn = { user, token: 'jwt' };

const wrapperWith = (initialState) =>
  function Wrapper({ children }) {
    return <AuthProvider initialState={initialState}>{children}</AuthProvider>;
  };

beforeEach(() => {
  window.localStorage.clear();
  fake.handlers.clear();
  fake.connect.mockClear();
});

describe('restoring a saved session', () => {
  it.each([429, 500])('keeps the token when /me answers %i', async (status) => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    mockFetchRoutes({ 'GET /api/auth/me': () => jsonResponse({ error: { code: 'X', message: 'nope' } }, { status }) });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });
    await waitFor(() => expect(result.current.status).toBe('unreachable'));
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe('jwt');
  });

  it('retrySession signs back in once the server recovers', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    let healthy = false;
    mockFetchRoutes({
      'GET /api/auth/me': () => {
        if (!healthy) throw new TypeError('Failed to fetch');
        return { user };
      },
    });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });
    await waitFor(() => expect(result.current.status).toBe('unreachable'));
    healthy = true;
    act(() => result.current.retrySession());
    await waitFor(() => expect(result.current.status).toBe('authenticated'));
    expect(result.current.user.username).toBe('ada');
  });
});

describe('signing out', () => {
  it('tells the server with the current token and signs out without waiting', () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    const { fetchMock, calls } = mockFetchRoutes({ 'POST /api/auth/logout': () => new Promise(() => {}) });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith(signedIn) });
    act(() => {
      result.current.logout();
    });
    expect(result.current.status).toBe('anonymous');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /api/auth/logout']);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer jwt');
  });

  it('still signs the browser out when the server is unreachable', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', fetchMock);
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith(signedIn) });
    await act(async () => {
      result.current.logout();
    });
    expect(result.current.status).toBe('anonymous');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('a 401 from another request signs out without calling logout', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    const { calls } = mockFetchRoutes({ 'GET /api/profile': unauthorized, 'POST /api/auth/logout': noContent });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith(signedIn) });
    const { http } = await import('@/api/http');
    await act(async () => {
      await http.get('/api/profile').catch(() => {});
    });
    expect(result.current.status).toBe('anonymous');
    expect(calls.map((c) => c.url)).toEqual(['/api/profile']);
  });

  it('verifySession signs out without a request when the token is already gone', async () => {
    const { fetchMock } = mockFetchRoutes({});
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith(signedIn) });
    let returned = 'sentinel';
    await act(async () => {
      returned = await result.current.verifySession();
    });
    expect(returned).toBeNull();
    expect(result.current.status).toBe('anonymous');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('sign-out from elsewhere', () => {
  let auth;
  function Probe() {
    auth = useAuth();
    return null;
  }
  const mount = () =>
    render(
      <AuthProvider initialState={signedIn}>
        <SocketProvider>
          <Probe />
        </SocketProvider>
      </AuthProvider>,
    );

  it('signs out when the server drops the socket and the session is dead', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    mockFetchRoutes({ 'GET /api/auth/me': unauthorized });
    mount();
    await act(async () => fake.fire('disconnect', 'io server disconnect'));
    await waitFor(() => expect(auth.status).toBe('anonymous'));
    expect(fake.connect).not.toHaveBeenCalled();
  });

  it('reconnects when the server drops the socket but the session is still valid', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    mockFetchRoutes({ 'GET /api/auth/me': { user } });
    mount();
    await act(async () => fake.fire('disconnect', 'io server disconnect'));
    await waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(1));
    expect(auth.status).toBe('authenticated');
  });

  it('signs out a second tab whose token was already removed', async () => {
    const { fetchMock } = mockFetchRoutes({});
    mount();
    await act(async () => fake.fire('disconnect', 'io server disconnect'));
    await waitFor(() => expect(auth.status).toBe('anonymous'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('checks the session when the socket handshake is refused', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    mockFetchRoutes({ 'GET /api/auth/me': unauthorized });
    mount();
    await act(async () => fake.fire('connect_error', new Error('UNAUTHORIZED')));
    await waitFor(() => expect(auth.status).toBe('anonymous'));
  });

  it('leaves an ordinary network drop alone', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    const { fetchMock } = mockFetchRoutes({});
    mount();
    await act(async () => fake.fire('disconnect', 'transport close'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(auth.status).toBe('authenticated');
  });
});

describe('unreachable server screen', () => {
  const unreachable = { status: 'unreachable', user: null, token: 'jwt' };
  const tree = (guard) => (
    <Routes>
      <Route element={guard}>
        <Route path="/page" element={<p>inside</p>} />
      </Route>
      <Route path="/login" element={<p>login page</p>} />
    </Routes>
  );

  it.each([
    ['RequireAuth', <RequireAuth key="a" />],
    ['RequireAdmin', <RequireAdmin key="b" />],
    ['RedirectIfAuthed', <RedirectIfAuthed key="c" />],
  ])('%s shows it', (_name, guard) => {
    renderWithProviders(tree(guard), { auth: unreachable, routerProps: { initialEntries: ['/page'] } });
    expect(screen.getByRole('heading', { name: "Can't reach the server" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByText('inside')).not.toBeInTheDocument();
  });

  it('Sign out leaves it for the login page', async () => {
    mockFetchRoutes({ 'POST /api/auth/logout': noContent });
    renderWithProviders(tree(<RequireAuth />), { auth: unreachable, routerProps: { initialEntries: ['/page'] } });
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText('login page')).toBeInTheDocument();
  });
});

describe('SessionCacheReset', () => {
  it('drops cached data when the user signs out', async () => {
    mockFetchRoutes({ 'POST /api/auth/logout': noContent });
    const client = createTestQueryClient();
    client.setDefaultOptions({ queries: { gcTime: Infinity } });
    let auth;
    function Probe() {
      auth = useAuth();
      return null;
    }
    render(
      <QueryClientProvider client={client}>
        <AuthProvider initialState={signedIn}>
          <SessionCacheReset />
          <Probe />
        </AuthProvider>
      </QueryClientProvider>,
    );
    client.setQueryData(['profile'], { user });
    expect(client.getQueryData(['profile'])).toBeDefined();
    await act(async () => {
      auth.logout();
    });
    expect(client.getQueryData(['profile'])).toBeUndefined();
  });
});
