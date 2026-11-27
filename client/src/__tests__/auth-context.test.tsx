/**
 * Tests for src/context/AuthContext.tsx — session state, login/register/logout,
 * token hydration and the global 401 sign-out (FR-01, NFR-03).
 *
 * `@/lib/socket` is mocked so logout's resetSocket() is observable without a
 * real socket.io client.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { TOKEN_KEY } from '@/lib/storage';
import { jsonResponse, makeAdmin, makeUser, mockFetchRoutes } from './test-utils';

vi.mock('@/lib/socket', () => ({
  resetSocket: vi.fn(),
  getSocket: vi.fn(),
  connectSocket: vi.fn(),
  disconnectSocket: vi.fn(),
  emitWithAck: vi.fn(),
  isSocketError: () => false,
}));

import { resetSocket } from '@/lib/socket';

function wrapperWith(initialState?: Parameters<typeof AuthProvider>[0]['initialState']) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <AuthProvider initialState={initialState}>{children}</AuthProvider>;
  };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(resetSocket).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useAuth guard', () => {
  it('throws when used outside AuthProvider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useAuth())).toThrow(/inside AuthProvider/);
    spy.mockRestore();
  });
});

describe('initial state', () => {
  it('is anonymous with no stored token and does not call the API', () => {
    const { fetchMock } = mockFetchRoutes({});
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });
    expect(result.current.status).toBe('anonymous');
    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
    expect(result.current.isAdmin).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('honours initialState (test hook) and derives status from user presence', () => {
    const user = makeUser();
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith({ user, token: 't' }) });
    expect(result.current.status).toBe('authenticated');
    expect(result.current.user).toEqual(user);
    expect(result.current.token).toBe('t');
  });

  it('derives isAdmin from user.role', () => {
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith({ user: makeAdmin(), token: 't' }) });
    expect(result.current.isAdmin).toBe(true);
  });
});

describe('hydration from a stored token', () => {
  it('starts in loading and becomes authenticated after /api/auth/me succeeds', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'stored-jwt');
    const user = makeUser({ username: 'restored' });
    const { fetchMock, calls } = mockFetchRoutes({ 'GET /api/auth/me': { user } });

    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });
    expect(result.current.status).toBe('loading');
    expect(result.current.token).toBe('stored-jwt');

    await waitFor(() => expect(result.current.status).toBe('authenticated'));
    expect(result.current.user?.username).toBe('restored');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(calls[0].url).toBe('/api/auth/me');
    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer stored-jwt');
  });

  it('signs out and clears the dead token when /api/auth/me returns 401', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'expired-jwt');
    mockFetchRoutes({
      'GET /api/auth/me': () => jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Token expired' } }, { status: 401 }),
    });

    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });
    await waitFor(() => expect(result.current.status).toBe('anonymous'));
    expect(result.current.user).toBeNull();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(resetSocket).toHaveBeenCalled();
  });

  it('also signs out on a network failure during hydration', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });
    await waitFor(() => expect(result.current.status).toBe('anonymous'));
  });
});

describe('login', () => {
  it('posts trimmed credentials, stores the token and sets authenticated state', async () => {
    const user = makeUser();
    const { calls } = mockFetchRoutes({ 'POST /api/auth/login': { token: 'new-jwt', user } });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });

    let returned: unknown;
    await act(async () => {
      returned = await result.current.login('  ada@example.com  ', 'hunter22');
    });

    expect(returned).toEqual(user);
    expect(calls[0].body).toEqual({ email: 'ada@example.com', password: 'hunter22' });
    expect(result.current.status).toBe('authenticated');
    expect(result.current.user).toEqual(user);
    expect(result.current.token).toBe('new-jwt');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe('new-jwt');
  });

  it('does not trim the password', async () => {
    const { calls } = mockFetchRoutes({ 'POST /api/auth/login': { token: 'j', user: makeUser() } });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });
    await act(async () => {
      await result.current.login('a@b.co', ' spaced ');
    });
    expect(calls[0].body.password).toBe(' spaced ');
  });

  it('rejects with the API error and stays anonymous on bad credentials (no global sign-out loop)', async () => {
    mockFetchRoutes({
      'POST /api/auth/login': () => jsonResponse({ error: { code: 'INVALID_CREDENTIALS', message: 'Wrong email or password' } }, { status: 401 }),
    });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });

    await expect(
      act(async () => {
        await result.current.login('a@b.co', 'bad');
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS', status: 401 });

    expect(result.current.status).toBe('anonymous');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
    // silent401 on the login call means logout()/resetSocket must NOT have fired.
    expect(resetSocket).not.toHaveBeenCalled();
  });
});

describe('register', () => {
  it('posts trimmed username/email and signs the user in', async () => {
    const user = makeUser({ username: 'newbie' });
    const { calls } = mockFetchRoutes({ 'POST /api/auth/register': { token: 'reg-jwt', user } });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });

    await act(async () => {
      await result.current.register(' newbie ', ' n@b.co ', 'password1');
    });

    expect(calls[0].url).toBe('/api/auth/register');
    expect(calls[0].body).toEqual({ username: 'newbie', email: 'n@b.co', password: 'password1' });
    expect(result.current.status).toBe('authenticated');
    expect(result.current.user?.username).toBe('newbie');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe('reg-jwt');
  });

  it('never sends a role field (server decides roles — NFR-03)', async () => {
    const { calls } = mockFetchRoutes({ 'POST /api/auth/register': { token: 'j', user: makeUser() } });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });
    await act(async () => {
      await result.current.register('u', 'u@b.co', 'password1');
    });
    expect(Object.keys(calls[0].body).sort()).toEqual(['email', 'password', 'username']);
  });
});

describe('logout', () => {
  it('clears token, user, and tears down the socket', () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith({ user: makeUser(), token: 'jwt' }) });
    act(() => {
      result.current.logout();
    });
    expect(result.current.status).toBe('anonymous');
    expect(result.current.user).toBeNull();
    expect(result.current.token).toBeNull();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(resetSocket).toHaveBeenCalledTimes(1);
  });
});

describe('global 401 handling', () => {
  it('signs out when any authenticated API call returns 401', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    mockFetchRoutes({
      'GET /api/profile': () => jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Expired' } }, { status: 401 }),
    });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith({ user: makeUser(), token: 'jwt' }) });
    expect(result.current.status).toBe('authenticated');

    const { http } = await import('@/api/http');
    await act(async () => {
      await http.get('/api/profile').catch(() => {});
    });

    expect(result.current.status).toBe('anonymous');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
  });
});

describe('refreshUser / updateUser', () => {
  it('refreshUser re-fetches /api/auth/me and replaces the user', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    const fresh = makeUser({ xp: 1_280, rank: { tier: 'Silver', position: 5, nextTier: 'Gold', nextTierXp: 1_500 } });
    mockFetchRoutes({ 'GET /api/auth/me': { user: fresh } });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith({ user: makeUser({ xp: 1_200 }), token: 'jwt' }) });

    let returned: unknown;
    await act(async () => {
      returned = await result.current.refreshUser();
    });
    expect(returned).toEqual(fresh);
    expect(result.current.user?.xp).toBe(1_280);
    expect(result.current.user?.rank.position).toBe(5);
  });

  it('refreshUser returns null without a token and does not hit the network', async () => {
    const { fetchMock } = mockFetchRoutes({});
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith({ user: makeUser(), token: null }) });
    let returned: unknown = 'sentinel';
    await act(async () => {
      returned = await result.current.refreshUser();
    });
    expect(returned).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refreshUser swallows errors and returns null', async () => {
    window.localStorage.setItem(TOKEN_KEY, 'jwt');
    mockFetchRoutes({ 'GET /api/auth/me': () => jsonResponse({ error: { code: 'SERVER', message: 'boom' } }, { status: 500 }) });
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith({ user: makeUser(), token: 'jwt' }) });
    let returned: unknown = 'sentinel';
    await act(async () => {
      returned = await result.current.refreshUser();
    });
    expect(returned).toBeNull();
    expect(result.current.status).toBe('authenticated');
  });

  it('updateUser merges a partial patch (e.g. XP after a match — AC-04)', () => {
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith({ user: makeUser({ xp: 100 }), token: 'jwt' }) });
    act(() => {
      result.current.updateUser({ xp: 180, badges: [{ key: 'b', name: 'B', description: '', icon: '' }] });
    });
    expect(result.current.user?.xp).toBe(180);
    expect(result.current.user?.badges).toHaveLength(1);
    expect(result.current.user?.username).toBe('ada'); // untouched fields preserved
  });

  it('updateUser is a no-op when anonymous', () => {
    const { result } = renderHook(() => useAuth(), { wrapper: wrapperWith() });
    act(() => {
      result.current.updateUser({ xp: 999 });
    });
    expect(result.current.user).toBeNull();
  });
});
