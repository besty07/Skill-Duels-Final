import { Link } from 'react-router-dom';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Logo } from '@/components/Logo';

export function NotFound() {
  useDocumentTitle('Page not found');
  return (
    <main id="main" className="status-screen" tabIndex={-1}>
      <div className="inner">
        <Logo size={40} decorative />
        <span className="code">404</span>
        <h1>Nothing to duel here</h1>
        <p>The page you asked for does not exist. Head back to the arena.</p>
        <div className="row">
          <Link to="/dashboard" className="btn btn-primary">
            Dashboard
          </Link>
          <Link to="/" className="btn btn-outline">
            Home
          </Link>
        </div>
      </div>
    </main>
  );
}
