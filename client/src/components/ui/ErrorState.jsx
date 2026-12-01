import { AlertCircle } from 'lucide-react';
import { errorMessage } from '@/api';
import { Button } from '@/components/ui/Button';

/** Shown in place of a data block whose request failed and left nothing to display. */
export function ErrorState({ error, onRetry, retrying, title = 'Could not load this' }) {
  const retry = () => {
    // This button is about to be replaced by a loading state; keep focus on the page.
    document.getElementById('main')?.focus();
    onRetry();
  };

  return (
    <div className="card" role="alert">
      <div className="empty">
        <AlertCircle size={32} aria-hidden="true" />
        <h3>{title}</h3>
        <p>{errorMessage(error)}</p>
        <Button variant="outline" onClick={retry} loading={retrying}>
          Try again
        </Button>
      </div>
    </div>
  );
}
