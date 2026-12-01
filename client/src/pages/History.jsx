import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { History as HistoryIcon } from 'lucide-react';
import { errorMessage, profileApi, qk } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Alert } from '@/components/ui/Alert';
import { ErrorState } from '@/components/ui/ErrorState';
import { LinkButton } from '@/components/ui/Button';
import { EmptyState, Pagination, Skeleton, Stat } from '@/components/ui/Primitives';
import { MatchRow } from '@/components/MatchRow';
import { accuracy, winRate } from '@/lib/rank';

const LIMIT = 15;

export function HistoryPage() {
  useDocumentTitle('Match history');
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: qk.history(page),
    queryFn: () => profileApi.history({ page, limit: LIMIT }),
    placeholderData: keepPreviousData,
  });
  const { data, isPending, isError, error, isFetching } = query;

  if (!user) return null;
  const matches = data?.matches ?? [];

  return (
    <div className="page page-narrow">
      <header className="page-header">
        <div>
          <p className="eyebrow">Record</p>
          <h1>Match history</h1>
          <p>Every duel you have played, newest first. Open one to review each question and both answers.</p>
        </div>
      </header>

      <section className="grid grid-stats" aria-label="Lifetime record">
        <Stat label="Played" value={user.stats.matchesPlayed} />
        <Stat label="Win rate" value={`${winRate(user.stats.wins, user.stats.matchesPlayed)}%`} meta={`${user.stats.wins}W · ${user.stats.losses}L · ${user.stats.draws}D`} />
        <Stat label="Accuracy" value={`${accuracy(user.stats.correctAnswers, user.stats.questionsAnswered)}%`} meta={`${user.stats.correctAnswers}/${user.stats.questionsAnswered} correct`} />
        <Stat label="Best streak" value={user.stats.bestWinStreak} meta={`Current ${user.stats.currentWinStreak}`} />
      </section>

      {isError && data && <Alert kind="error">{errorMessage(error)}</Alert>}

      {isPending ? (
        <Skeleton block style={{ height: '20rem' }} />
      ) : isError && !data ? (
        <ErrorState error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : matches.length === 0 ? (
        <div className="card">
          <EmptyState icon={<HistoryIcon size={36} aria-hidden="true" />} title="No duels on record" description="Your finished matches appear here with scores, XP and a full answer review." action={<LinkButton to="/play" variant="primary">Play your first duel</LinkButton>} />
        </div>
      ) : (
        <ul className="match-list" aria-busy={isFetching || undefined}>
          {matches.map((m) => (
            <MatchRow key={m.id} match={m} userId={user.id} />
          ))}
        </ul>
      )}

      {data && <Pagination page={page} limit={LIMIT} total={data.total} onChange={setPage} />}
    </div>
  );
}
