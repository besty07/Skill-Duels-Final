import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { authApi, getToken, onUnauthorized, setToken } from '@/api';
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

  const logout = useCallback(() => {
    setToken(null);
    resetSocket();
    setState({ status: 'anonymous', user: null, token: null });
  }, []);

  // Hydrate from a stored token on boot. The effect is safe to re-run (it is
  // idempotent and cancels stale responses), which keeps StrictMode happy.
  useEffect(() => {
    if (skipHydration.current) return;
    const token = getToken();
    if (!token) return;
    let cancelled = false;
    authApi
      .me()
      .then(({ user }) => {
        if (!cancelled) setState({ status: 'authenticated', user, token });
      })
      .catch(() => {
        if (!cancelled) logout();
      });
    return () => {
      cancelled = true;
    };
  }, [logout]);

  // Any 401 from the API means the token is dead: sign out everywhere.
  useEffect(() => onUnauthorized(logout), [logout]);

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
    if (!getToken()) return null;
    try {
      const { user } = await authApi.me();
      setState((prev) => ({ ...prev, status: 'authenticated', user }));
      return user;
    } catch {
      return null;
    }
  }, []);

  const updateUser = useCallback((patch) => {
    setState((prev) => (prev.user ? { ...prev, user: { ...prev.user, ...patch } } : prev));
  }, []);

  const value = useMemo(
    () => ({
      ...state,
      isAdmin: state.user?.role === 'admin',
      login,
      register,
      logout,
      refreshUser,
      updateUser,
    }),
    [state, login, register, logout, refreshUser, updateUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
