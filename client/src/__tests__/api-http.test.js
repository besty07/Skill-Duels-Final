/**
 * Unit tests for src/api/http.js — fetch wrapper, JWT header, error envelope, 401 handling (FR-01, NFR-03).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, errorMessage, getToken, http, isApiError, onUnauthorized, request, setToken } from '@/api/http';
import { TOKEN_KEY } from '@/lib/storage';

function jsonResponse(body, init = {}) {
  const status = init.status ?? 200;
  return new Response(body === undefined ? '' : JSON.stringify(body), {
    status,
    statusText: init.statusText ?? '',
    headers: { 'Content-Type': 'application/json' },
  });
}

let fetchMock;

beforeEach(() => {
  window.localStorage.clear();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('token helpers', () => {
  it('persist and clear the JWT under the namespaced key', () => {
    expect(getToken()).toBeNull();
    setToken('abc.def.ghi');
    expect(getToken()).toBe('abc.def.ghi');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe('abc.def.ghi');
    setToken(null);
    expect(getToken()).toBeNull();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
  });
});

describe('request()', () => {
  it('sends Accept header and no body/Content-Type for GET', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: 1 }));
    await request('/api/health');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/health');
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeUndefined();
    const headers = init?.headers;
    expect(headers.Accept).toBe('application/json');
    expect(headers['Content-Type']).toBeUndefined();
    expect(headers.Authorization).toBeUndefined();
  });

  it('attaches Authorization: Bearer <token> when a token is stored (NFR-03)', async () => {
    setToken('tok123');
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await request('/api/profile');
    const headers = fetchMock.mock.calls[0][1]?.headers;
    expect(headers.Authorization).toBe('Bearer tok123');
  });

  it('JSON-encodes bodies and sets Content-Type', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await http.post('/api/auth/login', { email: 'a@b.co', password: 'pw' });
    const init = fetchMock.mock.calls[0][1];
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ email: 'a@b.co', password: 'pw' }));
    expect(init.headers['Content-Type']).toBe('application/json');
  });

  it('serialises query params and drops empty/null/undefined values', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await http.get('/api/leaderboard/global', { query: { page: 2, limit: 25, search: '', nothing: null, skip: undefined, flag: false } });
    const url = fetchMock.mock.calls[0][0];
    expect(url.startsWith('/api/leaderboard/global?')).toBe(true);
    const params = new URLSearchParams(url.split('?')[1]);
    expect(params.get('page')).toBe('2');
    expect(params.get('limit')).toBe('25');
    expect(params.get('flag')).toBe('false');
    expect(params.has('search')).toBe(false);
    expect(params.has('nothing')).toBe(false);
    expect(params.has('skip')).toBe(false);
  });

  it('omits the "?" entirely when every query value is empty', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await http.get('/api/categories', { query: { a: '', b: undefined } });
    expect(fetchMock.mock.calls[0][0]).toBe('/api/categories');
  });

  it('returns parsed JSON on success', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ user: { id: 'u1' } }));
    await expect(request('/api/auth/me')).resolves.toEqual({ user: { id: 'u1' } });
  });

  it('returns null for an empty 2xx body (e.g. 204)', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(request('/api/x')).resolves.toBeNull();
  });

  it('exposes PUT / PATCH / DELETE verbs', async () => {
    fetchMock.mockImplementation(async () => jsonResponse({}));
    await http.put('/api/a', { x: 1 });
    await http.patch('/api/b', { y: 2 });
    await http.delete('/api/c');
    expect(fetchMock.mock.calls.map((c) => c[1]?.method)).toEqual(['PUT', 'PATCH', 'DELETE']);
  });

  it('forwards an AbortSignal', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    const controller = new AbortController();
    await request('/api/x', { signal: controller.signal });
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal);
  });
});

describe('error handling', () => {
  it('throws ApiError carrying status, code, message and details from the error envelope', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(
        { error: { code: 'VALIDATION_ERROR', message: 'Invalid input', details: { email: 'bad' } } },
        { status: 400 },
      ),
    );
    const err = await request('/api/auth/register', { method: 'POST', body: {} }).catch((e) => e);
    expect(isApiError(err)).toBe(true);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.message).toBe('Invalid input');
    expect(err.details).toEqual({ email: 'bad' });
    expect(err.name).toBe('ApiError');
  });

  it('falls back to HTTP_ERROR when the body is not an envelope', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>oops</html>', { status: 502, statusText: 'Bad Gateway' }));
    const err = await request('/api/x').catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(502);
    expect(err.code).toBe('HTTP_ERROR');
    expect(err.message).toBe('The server is unavailable right now. Try again in a moment.');
  });

  it.each([
    [500, 'The server ran into a problem. Try again in a moment.'],
    [501, 'The server ran into a problem. Try again in a moment.'],
    [502, 'The server is unavailable right now. Try again in a moment.'],
    [503, 'The server is unavailable right now. Try again in a moment.'],
    [504, 'The server is unavailable right now. Try again in a moment.'],
    [404, 'We could not find what you asked for.'],
    [413, 'That request is too large.'],
    [429, 'Too many attempts. Wait a minute and try again.'],
    [418, 'The request could not be completed. Please try again.'],
  ])('shows a plain message for a %i without the server error format', async (status, message) => {
    fetchMock.mockResolvedValueOnce(new Response('', { status, statusText: 'Raw Status Text' }));
    const err = await request('/api/x').catch((e) => e);
    expect(err.status).toBe(status);
    expect(err.message).toBe(message);
  });

  it('keeps a message the server wrote itself', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error' } }), { status: 500 }));
    const err = await request('/api/x').catch((e) => e);
    expect(err.message).toBe('Unexpected server error');
  });

  it('ApiError constructor defaults code to UNKNOWN and message to "Request failed (status)"', () => {
    const err = new ApiError(418, { code: '', message: '' });
    expect(err.code).toBe('UNKNOWN');
    expect(err.message).toBe('Request failed (418)');
  });

  it('notifies onUnauthorized listeners on 401 and allows unsubscribe', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);

    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Expired' } }, { status: 401 }));
    await request('/api/profile').catch(() => {});
    expect(listener).toHaveBeenCalledTimes(1);

    off();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Expired' } }, { status: 401 }));
    await request('/api/profile').catch(() => {});
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('does NOT notify listeners when silent401 is set (login form owns its own error)', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: 'INVALID_CREDENTIALS', message: 'Wrong password' } }, { status: 401 }));
    const err = await request('/api/auth/login', { method: 'POST', body: {}, silent401: true }).catch((e) => e);
    expect(err.code).toBe('INVALID_CREDENTIALS');
    expect(listener).not.toHaveBeenCalled();
    off();
  });

  it('does not notify listeners for non-401 errors', async () => {
    const listener = vi.fn();
    const off = onUnauthorized(listener);
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: { code: 'FORBIDDEN', message: 'Admins only' } }, { status: 403 }));
    await request('/api/admin/stats').catch(() => {});
    expect(listener).not.toHaveBeenCalled();
    off();
  });

  it('propagates network failures (fetch rejects with TypeError)', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(request('/api/x')).rejects.toBeInstanceOf(TypeError);
  });
});

describe('server clock sampling', () => {
  it('feeds serverTime from any JSON response into the clock offset', async () => {
    vi.resetModules();
    const time = await import('@/lib/time');
    const httpMod = await import('@/api/http');
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    fetchMock.mockResolvedValueOnce(jsonResponse({ serverTime: 1_003_000, user: {} }));
    await httpMod.request('/api/auth/me');
    expect(time.getClockOffset()).toBe(3_000);
    vi.useRealTimers();
  });
});

describe('errorMessage', () => {
  it('prefers the ApiError message', () => {
    expect(errorMessage(new ApiError(400, { code: 'X', message: 'Nope' }))).toBe('Nope');
  });

  it('translates TypeError (network) into a connectivity hint', () => {
    expect(errorMessage(new TypeError('Failed to fetch'))).toMatch(/cannot reach the server/i);
  });

  it('uses a generic Error message, else the fallback', () => {
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage(new Error(''))).toBe('Something went wrong. Please try again.');
    expect(errorMessage('string')).toBe('Something went wrong. Please try again.');
    expect(errorMessage(undefined, 'custom')).toBe('custom');
  });
});
