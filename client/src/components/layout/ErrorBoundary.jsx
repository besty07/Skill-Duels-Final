import { Component } from 'react';
import { Button } from '@/components/ui/Button';

/**
 * Catches render errors so a crashed page offers a way out instead of going blank.
 * Moving to another page (a new `resetKey`) clears the error.
 */
export class ErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(previous) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main id="main" className="status-screen" tabIndex={-1}>
        <div className="inner" role="alert">
          <span className="code">ERR</span>
          <h1>Something went wrong</h1>
          <p>This page hit a problem. Reload it, or head back to your dashboard.</p>
          <div className="row">
            <Button variant="primary" onClick={() => window.location.reload()}>
              Reload
            </Button>
            {/* A full page load, so nothing from the crashed screen survives. */}
            <a href="/dashboard" className="btn btn-outline">
              Go to dashboard
            </a>
          </div>
        </div>
      </main>
    );
  }
}
