import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { authApi, getToken, isApiError, onUnauthorized, profileApi, setToken } from '@/api';
import { resetSocket } from '@/lib/socket';

export const AuthContext = createContext(null);

export function AuthProvider({ children, initialState }) {
  const [state, setState] = useState(() => {
    if (initialState) {
      const token = initialState.token ?? null;
      const user = initialState.user ?? null;
      return { status: initialState.status ?? (user ? 'authenticated' : 'anonymous'), user, token };
    }
    const token = getToken();
    return { status: token ? 'loading' : 'anonymous', user: null, token };
  });
  const skipHydration = useRef(Boolean(initialState));

  const applySession = useCallback((token, user) => {
    setToken(token);
    setState({ status: 'authenticated', user, token });
  }, []);

  /**
   * Sign this tab out (the token is already dead or gone). The stored token is removed only
   * if it is the one being forgotten: another tab may have signed in since.
   */
  const clearSession = useCallback((deadToken) => {
    if (getToken() === deadToken) setToken(null);
    resetSocket();
    setState({ status: 'anonymous', user: null, token: null });
  }, []);

  /** User sign-out: end the session on the server, and locally without waiting for it. */
  const logout = useCallback(() => {
    // The request reads the token as it starts, so it must be sent before clearing.
    // If it fails the browser still signs out; the token then lives until it expires.
    // A tab holding an older token than the stored one must not end that newer session.
    if (state.token && getToken() === state.token) authApi.logout().catch(() => {});
    clearSession(state.token);
  }, [state.token, clearSession]);

  const [attempt, setAttempt] = useState(0);

  /** Try restoring the saved session again after the server was unreachable. */
  const retrySession = useCallback(() => {
    if (!getToken()) {
      clearSession(null);
      return;
    }
    setState((prev) => ({ ...prev, status: 'loading' }));
    setAttempt((n) => n + 1);
  }, [clearSession]);

  // Hydrate from a stored token on boot. The effect is safe to re-run (it is
  // idempotent and cancels stale responses), which keeps StrictMode happy.
  useEffect(() => {
    if (skipHydration.current && attempt === 0) return;
    const token = getToken();
    if (!token) return;
    let cancelled = false;
    authApi
      .me()
      .then(({ user }) => {
        if (!cancelled) setState({ status: 'authenticated', user, token });
      })
      .catch((err) => {
        if (cancelled) return;
        // Only a rejected token ends the session; an outage keeps it for a retry.
        if (isApiError(err) && err.status === 401) clearSession(token);
        else setState({ status: 'unreachable', user: null, token });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, clearSession]);

  // Any 401 from the API means the token is dead: sign out in this browser.
  useEffect(
    () =>
      onUnauthorized((refused) => {
        const stored = getToken();
        // A late reply about an old token says nothing about a newer sign-in.
        if (stored && refused !== stored) return;
        clearSession(stored);
      }),
    [clearSession],
  );

  const login = useCallback(
    async (identifier, password) => {
      const { token, user } = await authApi.login({ email: identifier.trim(), password });
      applySession(token, user);
      return user;
    },
    [applySession],
  );

  const register = useCallback(
    async (username, email, password) => {
      const { token, user } = await authApi.register({ username: username.trim(), email: email.trim(), password });
      applySession(token, user);
      return user;
    },
    [applySession],
  );

  const refreshUser = useCallback(async () => {
    const token = getToken();
    if (!token) return null;
    try {
      const { user } = await authApi.me();
      // Signed out (or in as someone else) while waiting: this answer is out of date.
      if (getToken() !== token) return null;
      setState((prev) => ({ ...prev, status: 'authenticated', user, token }));
      return user;
    } catch {
      return null;
    }
  }, []);

  /** Check the session after the server dropped the connection. Signs out if it has ended. */
  const verifySession = useCallback(async () => {
    if (!getToken()) {
      clearSession(null);
      return null;
    }
    return refreshUser();
  }, [clearSession, refreshUser]);

  const updateUser = useCallback((patch) => {
    setState((prev) => (prev.user ? { ...prev, user: { ...prev.user, ...patch } } : prev));
  }, []);

  // Remembered until the page reloads, so a failed save cannot send the player round the welcome flow again.
  const [onboardedId, setOnboardedId] = useState(null);

  const completeOnboarding = useCallback(async () => {
    setOnboardedId(state.user?.id ?? null);
    try {
      await profileApi.completeOnboarding();
    } catch {
      // Not saved: the flow may appear again on a later visit.
    }
  }, [state.user?.id]);

  const user = useMemo(
    () => (state.user && state.user.id === onboardedId && state.user.onboardingPending ? { ...state.user, onboardingPending: false } : state.user),
    [state.user, onboardedId],
  );

  const value = useMemo(
    () => ({
      ...state,
      user,
      isAdmin: state.user?.role === 'admin',
      login,
      register,
      logout,
      refreshUser,
      updateUser,
      retrySession,
      verifySession,
      completeOnboarding,
    }),
    [state, user, login, register, logout, refreshUser, updateUser, retrySession, verifySession, completeOnboarding],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
