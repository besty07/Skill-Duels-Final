import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/Button';

export function BootScreen() {
  return (
    <div className="status-screen" role="status" aria-live="polite">
      <div className="inner">
        <Logo size={40} decorative />
        <span className="spinner" aria-hidden="true" />
        <p>Loading your arena…</p>
      </div>
    </div>
  );
}

/** Shown when a saved session cannot be checked because the server is not answering. */
export function UnreachableScreen() {
  const { retrySession, logout } = useAuth();
  return (
    <main id="main" className="status-screen" tabIndex={-1}>
      <div className="inner" role="alert">
        <Logo size={40} decorative />
        <h1>Can&apos;t reach the server</h1>
        <p>You are still signed in. Check your connection, then try again.</p>
        <div className="row">
          <Button variant="primary" onClick={retrySession}>
            Try again
          </Button>
          <Button variant="outline" onClick={logout}>
            Sign out
          </Button>
        </div>
      </div>
    </main>
  );
}

/** Blocks anonymous users; preserves the attempted URL for post-login redirect. */
export function RequireAuth() {
  const { status } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <BootScreen />;
  if (status === 'unreachable') return <UnreachableScreen />;
  if (status === 'anonymous') return <Navigate to="/login" replace state={{ from: location.pathname + location.search, reason: 'auth' }} />;
  return <Outlet />;
}

export function RequireAdmin() {
  const { status, isAdmin } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <BootScreen />;
  if (status === 'unreachable') return <UnreachableScreen />;
  if (status === 'anonymous') return <Navigate to="/login" replace state={{ from: location.pathname, reason: 'auth' }} />;
  if (!isAdmin) return <Navigate to="/dashboard" replace state={{ notice: 'That page is for administrators only.' }} />;
  return <Outlet />;
}

/** Keeps signed-in users away from the auth pages. */
export function RedirectIfAuthed() {
  const { status } = useAuth();
  if (status === 'loading') return <BootScreen />;
  if (status === 'unreachable') return <UnreachableScreen />;
  if (status === 'authenticated') return <Navigate to="/dashboard" replace />;
  return <Outlet />;
}
