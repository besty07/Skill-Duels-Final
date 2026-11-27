/**
 * Tests for src/components/layout/Guards.tsx — route protection (FR-01, NFR-03 RBAC on the client).
 */
import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Route, Routes, useLocation } from 'react-router-dom';
import { RedirectIfAuthed, RequireAdmin, RequireAuth } from '@/components/layout/Guards';
import { authedAs, makeAdmin, makeUser, renderWithProviders } from './test-utils';

vi.mock('@/lib/socket', () => ({
  resetSocket: vi.fn(),
  getSocket: vi.fn(),
  connectSocket: vi.fn(),
  disconnectSocket: vi.fn(),
  emitWithAck: vi.fn(),
  isSocketError: () => false,
}));

function LoginProbe() {
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from;
  return <div data-testid="login">login{from ? ` from=${from}` : ''}</div>;
}

function app() {
  return (
    <Routes>
      <Route path="/login" element={<LoginProbe />} />
      <Route path="/dashboard" element={<div data-testid="dashboard">dashboard</div>} />
      <Route element={<RequireAuth />}>
        <Route path="/play" element={<div data-testid="play">play</div>} />
      </Route>
      <Route element={<RequireAdmin />}>
        <Route path="/admin" element={<div data-testid="admin">admin</div>} />
      </Route>
      <Route element={<RedirectIfAuthed />}>
        <Route path="/register" element={<div data-testid="register">register</div>} />
      </Route>
    </Routes>
  );
}

describe('RequireAuth', () => {
  it('renders the child route for an authenticated user', () => {
    renderWithProviders(app(), { auth: authedAs(), routerProps: { initialEntries: ['/play'] } });
    expect(screen.getByTestId('play')).toBeInTheDocument();
  });

  it('redirects anonymous users to /login and remembers where they came from', () => {
    renderWithProviders(app(), { routerProps: { initialEntries: ['/play?tab=1'] } });
    expect(screen.getByTestId('login')).toHaveTextContent('from=/play?tab=1');
    expect(screen.queryByTestId('play')).not.toBeInTheDocument();
  });

  it('shows the boot screen (not a redirect) while the session is loading', () => {
    renderWithProviders(app(), { auth: { status: 'loading', user: null, token: 'jwt' }, routerProps: { initialEntries: ['/play'] } });
    expect(screen.getByRole('status')).toHaveTextContent(/loading your arena/i);
    expect(screen.queryByTestId('login')).not.toBeInTheDocument();
    expect(screen.queryByTestId('play')).not.toBeInTheDocument();
  });
});

describe('RequireAdmin', () => {
  it('lets admins through', () => {
    renderWithProviders(app(), { auth: authedAs(makeAdmin()), routerProps: { initialEntries: ['/admin'] } });
    expect(screen.getByTestId('admin')).toBeInTheDocument();
  });

  it('sends ordinary players to /dashboard', () => {
    renderWithProviders(app(), { auth: authedAs(makeUser()), routerProps: { initialEntries: ['/admin'] } });
    expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    expect(screen.queryByTestId('admin')).not.toBeInTheDocument();
  });

  it('sends anonymous users to /login', () => {
    renderWithProviders(app(), { routerProps: { initialEntries: ['/admin'] } });
    expect(screen.getByTestId('login')).toBeInTheDocument();
  });

  it('shows the boot screen while loading', () => {
    renderWithProviders(app(), { auth: { status: 'loading', user: null, token: 'jwt' }, routerProps: { initialEntries: ['/admin'] } });
    expect(screen.getByRole('status')).toBeInTheDocument();
  });
});

describe('RedirectIfAuthed', () => {
  it('shows the auth page to anonymous users', () => {
    renderWithProviders(app(), { routerProps: { initialEntries: ['/register'] } });
    expect(screen.getByTestId('register')).toBeInTheDocument();
  });

  it('bounces signed-in users to /dashboard', () => {
    renderWithProviders(app(), { auth: authedAs(), routerProps: { initialEntries: ['/register'] } });
    expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    expect(screen.queryByTestId('register')).not.toBeInTheDocument();
  });

  it('shows the boot screen while loading', () => {
    renderWithProviders(app(), { auth: { status: 'loading', user: null, token: 'jwt' }, routerProps: { initialEntries: ['/register'] } });
    expect(screen.getByRole('status')).toBeInTheDocument();
  });
});
