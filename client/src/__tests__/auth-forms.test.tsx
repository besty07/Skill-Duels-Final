/**
 * Tests for pages/auth/Login.tsx and Register.tsx — client-side validation,
 * submit flow, pending state, server-error display and redirects (FR-01, NFR-05, NFR-07).
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Login } from '@/pages/auth/Login';
import { Register } from '@/pages/auth/Register';
import { TOKEN_KEY } from '@/lib/storage';
import { jsonResponse, makeUser, mockFetchRoutes, renderWithProviders } from './test-utils';

vi.mock('@/lib/socket', () => ({
  resetSocket: vi.fn(),
  getSocket: vi.fn(),
  connectSocket: vi.fn(),
  disconnectSocket: vi.fn(),
  emitWithAck: vi.fn(),
  isSocketError: () => false,
}));

function Probe({ id }: { id: string }) {
  const location = useLocation();
  return (
    <div data-testid={id}>
      {id} {JSON.stringify(location.state ?? null)}
    </div>
  );
}

function authRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/dashboard" element={<Probe id="dashboard" />} />
      <Route path="/play" element={<Probe id="play" />} />
    </Routes>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

/* ------------------------------------------------------------------ */
/* Login                                                               */
/* ------------------------------------------------------------------ */

describe('Login page', () => {
  it('renders labelled fields, a submit button and a link to register', () => {
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    expect(screen.getByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(screen.getByLabelText('Email or username')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Sign in' })).toHaveAttribute('type', 'submit');
    expect(screen.getByTestId('link-register')).toHaveAttribute('href', '/register');
    expect(document.title).toBe('Sign in · SkillDuels');
  });

  it('shows inline validation errors and does not call the API when fields are empty', async () => {
    const { fetchMock } = mockFetchRoutes({});
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    const alerts = screen.getAllByRole('alert');
    expect(alerts.map((a) => a.textContent)).toEqual(['Enter your email or username.', 'Enter a password.']);
    expect(screen.getByLabelText('Email or username')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('validates a malformed email and a short password', async () => {
    const { fetchMock } = mockFetchRoutes({});
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    await userEvent.type(screen.getByLabelText('Email or username'), 'not-an-email@');
    await userEvent.type(screen.getByLabelText('Password'), 'short');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByText('That does not look like an email address.')).toBeInTheDocument();
    expect(screen.getByText('Use at least 8 characters.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts a username in the identifier field', async () => {
    const { calls } = mockFetchRoutes({ 'POST /api/auth/login': { token: 'jwt', user: makeUser() } });
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    await userEvent.type(screen.getByLabelText('Email or username'), 'ada_l');
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2222');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].body).toEqual({ email: 'ada_l', password: 'hunter2222' });
  });

  it('signs in, stores the token and redirects to /dashboard by default', async () => {
    mockFetchRoutes({ 'POST /api/auth/login': { token: 'jwt-1', user: makeUser() } });
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    await userEvent.type(screen.getByLabelText('Email or username'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2222');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByTestId('dashboard')).toBeInTheDocument();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe('jwt-1');
  });

  it('returns the user to the page they were trying to reach', async () => {
    mockFetchRoutes({ 'POST /api/auth/login': { token: 'jwt', user: makeUser() } });
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: [{ pathname: '/login', state: { from: '/play' } }] } });
    await userEvent.type(screen.getByLabelText('Email or username'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2222');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByTestId('play')).toBeInTheDocument();
  });

  it('ignores a non-relative "from" (open-redirect guard)', async () => {
    mockFetchRoutes({ 'POST /api/auth/login': { token: 'jwt', user: makeUser() } });
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: [{ pathname: '/login', state: { from: 'https://evil.example' } }] } });
    await userEvent.type(screen.getByLabelText('Email or username'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2222');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByTestId('dashboard')).toBeInTheDocument();
  });

  it('marks the button busy and shows pending copy while the request is in flight', async () => {
    let resolve: (r: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((r) => (resolve = r))),
    );
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    await userEvent.type(screen.getByLabelText('Email or username'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2222');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    const pendingBtn = await screen.findByRole('button', { name: 'Signing in…' });
    expect(pendingBtn).toHaveAttribute('aria-disabled', 'true');
    expect(pendingBtn).toHaveAttribute('aria-busy', 'true');

    resolve(jsonResponse({ token: 'jwt', user: makeUser() }));
    expect(await screen.findByTestId('dashboard')).toBeInTheDocument();
  });

  it('shows a friendly message on 401 and keeps the user on the page', async () => {
    mockFetchRoutes({
      'POST /api/auth/login': () => jsonResponse({ error: { code: 'INVALID_CREDENTIALS', message: 'nope' } }, { status: 401 }),
    });
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    await userEvent.type(screen.getByLabelText('Email or username'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'wrongpassword');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Email/username or password is incorrect.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
    // The form points assistive tech at the error container.
    expect(document.querySelector('form')).toHaveAttribute('aria-describedby', 'login-error');
  });

  it('shows a rate-limit message on 429 and the server message otherwise', async () => {
    mockFetchRoutes({ 'POST /api/auth/login': () => jsonResponse({ error: { code: 'RATE_LIMITED', message: 'slow' } }, { status: 429 }) });
    const first = renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    await userEvent.type(screen.getByLabelText('Email or username'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2222');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/Too many attempts/)).toBeInTheDocument();
    first.unmount();

    mockFetchRoutes({ 'POST /api/auth/login': () => jsonResponse({ error: { code: 'SERVER_ERROR', message: 'Database is down' } }, { status: 500 }) });
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    await userEvent.type(screen.getByLabelText('Email or username'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2222');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Database is down')).toBeInTheDocument();
  });

  it('shows a connectivity hint on network failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    await userEvent.type(screen.getByLabelText('Email or username'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2222');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText(/Cannot reach the server/)).toBeInTheDocument();
  });

  it('toggles password visibility with an accessible pressed state', async () => {
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    const toggle = screen.getByRole('button', { name: 'Show password' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(toggle);
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
    // Toggle-button pattern: constant label, state conveyed via aria-pressed.
    expect(screen.getByRole('button', { name: 'Show password' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the "account created" notice when arriving from registration', () => {
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: [{ pathname: '/login', state: { registered: true } }] } });
    expect(screen.getByRole('status')).toHaveTextContent(/Account created/);
  });

  it('clears a previous form error on the next submit', async () => {
    mockFetchRoutes({ 'POST /api/auth/login': () => jsonResponse({ error: { code: 'X', message: 'nope' } }, { status: 401 }) });
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/login'] } });
    await userEvent.type(screen.getByLabelText('Email or username'), 'ada@example.com');
    await userEvent.type(screen.getByLabelText('Password'), 'hunter2222');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText('Email/username or password is incorrect.');

    await userEvent.clear(screen.getByLabelText('Password'));
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.queryByText('Email/username or password is incorrect.')).not.toBeInTheDocument();
    expect(screen.getByText('Enter a password.')).toBeInTheDocument();
  });
});

/* ------------------------------------------------------------------ */
/* Register                                                            */
/* ------------------------------------------------------------------ */

describe('Register page', () => {
  async function fill({ username = 'ada_l', email = 'ada@example.com', password = 'hunter2222', confirm = password } = {}) {
    if (username) await userEvent.type(screen.getByLabelText('Username'), username);
    if (email) await userEvent.type(screen.getByLabelText('Email'), email);
    if (password) await userEvent.type(screen.getByLabelText('Password'), password);
    if (confirm) await userEvent.type(screen.getByLabelText('Confirm password'), confirm);
  }

  it('renders four labelled fields with hints and a link to login', () => {
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/register'] } });
    expect(screen.getByRole('heading', { name: 'Create your account' })).toBeInTheDocument();
    expect(screen.getByLabelText('Username')).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveAttribute('type', 'email');
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('Confirm password')).toBeInTheDocument();
    expect(screen.getByText('3–20 characters. Letters, numbers, underscores.')).toBeInTheDocument();
    expect(screen.getByText('At least 8 characters.')).toBeInTheDocument();
    expect(screen.getByTestId('link-login')).toHaveAttribute('href', '/login');
    expect(document.title).toBe('Create account · SkillDuels');
  });

  it('shows all four validation errors on an empty submit and skips the API', async () => {
    const { fetchMock } = mockFetchRoutes({});
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/register'] } });
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
      'Choose a username.',
      'Enter your email.',
      'Enter a password.',
      'Repeat your password.',
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('flags a password mismatch and bad username characters', async () => {
    mockFetchRoutes({});
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/register'] } });
    await fill({ username: 'bad name!', confirm: 'different1' });
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(screen.getByText('Letters, numbers and underscores only.')).toBeInTheDocument();
    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument();
  });

  it('registers, stores the token and lands on the dashboard with a welcome flag', async () => {
    const { calls } = mockFetchRoutes({ 'POST /api/auth/register': { token: 'jwt-r', user: makeUser({ username: 'ada_l' }) } });
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/register'] } });
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    const dash = await screen.findByTestId('dashboard');
    expect(dash).toHaveTextContent('"welcome":true');
    expect(calls[0].body).toEqual({ username: 'ada_l', email: 'ada@example.com', password: 'hunter2222' });
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe('jwt-r');
  });

  it('maps server field errors (409 with details) onto the matching inputs', async () => {
    mockFetchRoutes({
      'POST /api/auth/register': () =>
        jsonResponse({ error: { code: 'CONFLICT', message: 'Already taken', details: { username: 'That username is taken.' } } }, { status: 409 }),
    });
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/register'] } });
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('That username is taken.')).toBeInTheDocument();
    expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true');
    // No generic banner when a field-level error was shown.
    expect(screen.queryByText('Already taken')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument();
  });

  it('shows a generic conflict banner on 409 without details', async () => {
    mockFetchRoutes({ 'POST /api/auth/register': () => jsonResponse({ error: { code: 'CONFLICT', message: 'dup' } }, { status: 409 }) });
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/register'] } });
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('That username or email is already taken.')).toBeInTheDocument();
  });

  it('shows the server message when details are present but match no field', async () => {
    mockFetchRoutes({
      'POST /api/auth/register': () => jsonResponse({ error: { code: 'VALIDATION', message: 'Request rejected', details: { other: 'x' } } }, { status: 400 }),
    });
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/register'] } });
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('Request rejected')).toBeInTheDocument();
  });

  it('shows pending copy while submitting', async () => {
    let resolve: (r: Response) => void = () => {};
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((r) => (resolve = r))),
    );
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/register'] } });
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByRole('button', { name: 'Creating account…' })).toHaveAttribute('aria-disabled', 'true');
    resolve(jsonResponse({ token: 'jwt', user: makeUser() }));
    expect(await screen.findByTestId('dashboard')).toBeInTheDocument();
  });

  it('the show/hide toggle reveals both password fields together', async () => {
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/register'] } });
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Confirm password')).toHaveAttribute('type', 'text');
  });

  it('all controls are reachable by keyboard in order (NFR-07)', async () => {
    renderWithProviders(authRoutes(), { routerProps: { initialEntries: ['/register'] } });
    screen.getByLabelText('Username').focus();
    await userEvent.tab();
    expect(screen.getByLabelText('Email')).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByLabelText('Password')).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Show password' })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByLabelText('Confirm password')).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'Create account' })).toHaveFocus();
  });
});
