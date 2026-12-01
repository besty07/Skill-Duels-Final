import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Layers, Shuffle, Swords } from 'lucide-react';
import { categoriesApi, errorMessage, qk } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Alert } from '@/components/ui/Alert';
import { ErrorState } from '@/components/ui/ErrorState';
import { LinkButton } from '@/components/ui/Button';
import { EmptyState, Skeleton } from '@/components/ui/Primitives';

export function Categories() {
  useDocumentTitle('Categories');
  const { isAdmin } = useAuth();
  const query = useQuery({ queryKey: qk.categories, queryFn: categoriesApi.list });
  const { data, isPending, isError, error } = query;
  const categories = data?.categories ?? [];

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Skill categories</p>
          <h1>Choose your ground</h1>
          <p>Each duel draws seven random questions from one category. Pick a strength to climb fast, or a weakness to learn fast.</p>
        </div>
        <LinkButton to="/play" variant="outline" icon={<Shuffle size={16} aria-hidden="true" />}>
          Any category
        </LinkButton>
      </header>

      {isError && data && <Alert kind="error">{errorMessage(error)}</Alert>}

      {isPending ? (
        <div className="grid grid-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} block style={{ height: '11rem' }} />
          ))}
        </div>
      ) : isError && !data ? (
        <ErrorState error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : categories.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<Layers size={36} aria-hidden="true" />}
            title="No categories yet"
            description={isAdmin ? 'Create the first category and add questions from the admin panel.' : 'An administrator needs to add categories before duels can start.'}
            action={isAdmin ? <LinkButton to="/admin/categories" variant="primary">Open admin</LinkButton> : undefined}
          />
        </div>
      ) : (
        <ul className="grid grid-3 category-grid" aria-label="Categories">
          {categories.map((c) => {
            const playable = c.questionCount > 0;
            return (
              <li key={c.id} className="card card-interactive category-card" data-testid={`card-category-${c.id}`}>
                <div className="category-head">
                  <span className="category-icon" aria-hidden="true">
                    {c.icon || '◆'}
                  </span>
                  <span className="tag">{c.questionCount} question{c.questionCount === 1 ? '' : 's'}</span>
                </div>
                <h2>{c.name}</h2>
                <p className="muted text-sm">{c.description || 'Mixed questions from this skill area.'}</p>
                {playable ? (
                  <Link to={`/play/${c.id}`} className="btn btn-primary" data-testid={`button-play-${c.id}`}>
                    <Swords size={16} aria-hidden="true" />
                    Duel in {c.name}
                  </Link>
                ) : (
                  <span className="btn" aria-disabled="true" style={{ opacity: 0.6 }}>
                    No questions yet
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
