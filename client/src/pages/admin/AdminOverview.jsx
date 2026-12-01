import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, FolderCog, ListChecks } from 'lucide-react';
import { adminApi, errorMessage, qk } from '@/api';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Alert } from '@/components/ui/Alert';
import { ErrorState } from '@/components/ui/ErrorState';
import { Skeleton, Stat } from '@/components/ui/Primitives';

export function AdminOverview() {
  useDocumentTitle('Admin');
  const stats = useQuery({ queryKey: qk.adminStats, queryFn: adminApi.stats, refetchInterval: 15_000 });
  const categories = useQuery({ queryKey: qk.adminCategories, queryFn: adminApi.categories.list });
  const empty = (categories.data?.categories ?? []).filter((c) => c.isActive && c.questionCount === 0);

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Admin</p>
          <h1>Content & activity</h1>
          <p>Manage the question bank. New questions are available to the very next duel in their category.</p>
        </div>
        <div className="row">
          <Link to="/admin/categories" className="btn btn-outline">
            <FolderCog size={16} aria-hidden="true" /> Categories
          </Link>
          <Link to="/admin/questions" className="btn btn-primary">
            <ListChecks size={16} aria-hidden="true" /> Questions
          </Link>
        </div>
      </header>

      {stats.isError && stats.data && <Alert kind="error">{errorMessage(stats.error)}</Alert>}

      {stats.isPending ? (
        <Skeleton block style={{ height: '7rem' }} />
      ) : stats.data ? (
        <section className="grid grid-stats" aria-label="Platform statistics">
          <Stat label="Players" value={stats.data.users} meta={`${stats.data.onlineUsers} online now`} />
          <Stat label="Categories" value={stats.data.categories} />
          <Stat label="Questions" value={stats.data.questions} />
          <Stat label="Live duels" value={stats.data.matches.active} meta={`${stats.data.matches.finished} finished`} accent />
          <Stat label="In queue" value={stats.data.queueSize} />
        </section>
      ) : (
        <ErrorState title="Could not load statistics" error={stats.error} onRetry={stats.refetch} retrying={stats.isFetching} />
      )}

      {empty.length > 0 && (
        <Alert kind="warning" role="status">
          <div className="stack stack-sm">
            <strong>
              {empty.length} active categor{empty.length === 1 ? 'y has' : 'ies have'} no questions:
            </strong>
            <span>{empty.map((c) => c.name).join(', ')}. Players cannot start duels there until you add some.</span>
            <Link to="/admin/questions" className="btn-link text-sm row" style={{ gap: 4 }}>
              Add questions <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
        </Alert>
      )}

      {categories.isError && categories.data && <Alert kind="error">{errorMessage(categories.error)}</Alert>}

      <section className="card">
        <div className="card-header">
          <h2>Categories at a glance</h2>
          <Link to="/admin/categories" className="btn-link text-sm">
            Manage
          </Link>
        </div>
        {categories.isPending ? (
          <div className="card-body">
            <Skeleton lines={4} />
          </div>
        ) : categories.isError && !categories.data ? (
          <div className="card-body">
            <ErrorState title="Could not load categories" error={categories.error} onRetry={categories.refetch} retrying={categories.isFetching} />
          </div>
        ) : (
          <div className="table-wrap" style={{ border: 'none', borderRadius: 0 }}>
            <table className="table">
              <caption className="visually-hidden">Categories with question counts</caption>
              <thead>
                <tr>
                  <th scope="col">Category</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="num">
                    Active questions
                  </th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {(categories.data?.categories ?? []).map((c) => (
                  <tr key={c.id}>
                    <td>
                      <span className="row">
                        <span aria-hidden="true">{c.icon}</span>
                        <span className="strong">{c.name}</span>
                      </span>
                    </td>
                    <td>
                      <span className={`tag ${c.isActive ? 'tag-success' : ''}`}>{c.isActive ? 'Active' : 'Hidden'}</span>
                    </td>
                    <td className="num mono">{c.questionCount}</td>
                    <td className="num">
                      <Link to={`/admin/questions?categoryId=${c.id}`} className="btn-link text-sm">
                        Questions
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
