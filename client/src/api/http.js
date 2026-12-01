import { storage, TOKEN_KEY } from '@/lib/storage';
import { sampleServerTime } from '@/lib/time';

/**
 * Base URL. Empty string = same-origin relative URLs (Vite proxy in dev,
 * Express static hosting in production). Set VITE_API_URL to point elsewhere.
 */
export const API_BASE = import.meta.env.VITE_API_URL?.replace(/\/$/, '') ?? '';

export class ApiError extends Error {
  status;
  code;
  details;

  constructor(status, body) {
    super(body.message || `Request failed (${status})`);
    this.name = 'ApiError';
    this.status = status;
    this.code = body.code || 'UNKNOWN';
    this.details = body.details;
  }
}

export function isApiError(err) {
  return err instanceof ApiError;
}

/** Plain wording for failures that arrive without the server's error format (proxies, crashes). */
export function statusMessage(status) {
  if (status === 502 || status === 503 || status === 504) return 'The server is unavailable right now. Try again in a moment.';
  if (status >= 500) return 'The server ran into a problem. Try again in a moment.';
  if (status === 404) return 'We could not find what you asked for.';
  if (status === 413) return 'That request is too large.';
  if (status === 429) return 'Too many attempts. Wait a minute and try again.';
  return 'The request could not be completed. Please try again.';
}

/** Friendly message for any thrown value. */
export function errorMessage(err, fallback = 'Something went wrong. Please try again.') {
  if (isApiError(err)) return err.message || fallback;
  if (err instanceof TypeError) return 'Cannot reach the server. Check your connection and try again.';
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

const unauthorizedListeners = new Set();

/** Subscribe to 401 responses (used by AuthProvider to sign the user out). */
export function onUnauthorized(listener) {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

export function getToken() {
  return storage.get(TOKEN_KEY);
}

export function setToken(token) {
  if (token) storage.set(TOKEN_KEY, token);
  else storage.remove(TOKEN_KEY);
}

function buildQuery(query) {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue;
    params.set(k, String(v));
  }
  const s = params.toString();
  return s ? `?${s}` : '';
}

export async function request(path, options = {}) {
  const { method = 'GET', body, query, signal, silent401 } = options;
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${path}${buildQuery(query)}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });

  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (json && typeof json === 'object' && 'serverTime' in json) {
    sampleServerTime(json.serverTime);
  }

  if (!res.ok) {
    const envelope = json?.error;
    const err = new ApiError(res.status, envelope ?? { code: 'HTTP_ERROR', message: statusMessage(res.status) });
    if (res.status === 401 && !silent401) unauthorizedListeners.forEach((l) => l(token));
    throw err;
  }
  return json;
}

export const http = {
  get: (path, opts) => request(path, { ...opts, method: 'GET' }),
  post: (path, body, opts) => request(path, { ...opts, method: 'POST', body }),
  put: (path, body, opts) => request(path, { ...opts, method: 'PUT', body }),
  patch: (path, body, opts) => request(path, { ...opts, method: 'PATCH', body }),
  delete: (path, opts) => request(path, { ...opts, method: 'DELETE' }),
};
