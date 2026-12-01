import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Check, Swords, X } from 'lucide-react';
import { errorMessage, isApiError, matchesApi, qk } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Avatar, Skeleton, Tag } from '@/components/ui/Primitives';
import { outcomeForSummary, outcomeLabel, splitPlayers } from '@/lib/results';
import { formatDate, formatResponseTime } from '@/lib/time';

export function MatchReview() {
  const { matchId = '' } = useParams();
  const { user } = useAuth();
  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({ queryKey: qk.match(matchId), queryFn: () => matchesApi.get(matchId), enabled: Boolean(matchId) });
  const match = data?.match;
  useDocumentTitle(match ? `Review · ${match.category.name}` : 'Match review');

  if (!user) return null;

  if (isError && !data) {
    const forbidden = isApiError(error) && error.status === 403;
    const retryable = !forbidden && !(isApiError(error) && error.status === 404);
    return (
      <div className="status-screen">
        <div className="inner">
          <span className="code">{forbidden ? '403' : isApiError(error) && error.status === 404 ? '404' : 'ERR'}</span>
          <h1>{forbidden ? 'Not your match' : 'Match unavailable'}</h1>
          <p>{forbidden ? 'Only the two players (and admins) can review a match.' : errorMessage(error)}</p>
          <div className="row">
            {retryable && (
              <Button
                variant="primary"
                onClick={() => {
                  document.getElementById('main')?.focus();
                  refetch();
                }}
                loading={isFetching}
              >
                Try again
              </Button>
            )}
            <Link to="/history" className="btn btn-outline">
              Back to history
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (isLoading || !match) {
    return (
      <div className="page page-narrow">
        <Skeleton lines={2} />
        <Skeleton block style={{ height: '20rem' }} />
      </div>
    );
  }

  const { me, opponent } = splitPlayers(match.players, user.id);
  const outcome = match.status === 'finished' ? outcomeForSummary(match, user.id) : null;
  const isParticipant = Boolean(me);

  return (
    <div className="page page-narrow">
      <Link to="/history" className="btn-link text-sm row" style={{ gap: 4, alignSelf: 'flex-start' }}>
        <ArrowLeft size={14} aria-hidden="true" /> Match history
      </Link>
      {isError && <Alert kind="error">{errorMessage(error)}</Alert>}
      <header className="page-header">
        <div>
          <p className="eyebrow">
            {match.category.name} · {formatDate(match.finishedAt ?? match.startedAt)}
          </p>
          <h1>{match.status === 'active' ? 'Duel in progress' : match.status === 'abandoned' ? 'Abandoned duel' : outcome ? outcomeLabel(outcome) : 'Match'}</h1>
          <p>
            {match.endReason === 'forfeit' && 'Ended by forfeit. '}
            {match.questionCount} questions
            {me && ` · you earned +${me.xpEarned} XP`}
          </p>
        </div>
        {match.status === 'active' && (
          <Link to={`/battle/${match.id}`} className="btn btn-primary">
            <Swords size={16} aria-hidden="true" /> Rejoin
          </Link>
        )}
      </header>

      <div className="review-scores card">
        <div className="card-body result-scores" style={{ padding: 0 }}>
          {[me ?? match.players[0], opponent ?? match.players[1]].map((p, i) =>
            p ? (
              <div key={p.userId} className={`result-player ${match.winnerId === p.userId ? 'is-winner' : ''}`}>
                <Avatar name={p.username} size="lg" tone={i === 0 ? 'primary' : 'secondary'} />
                <span className="name">{p.userId === user.id ? 'You' : p.username}</span>
                <span className="final mono">{p.score}</span>
                <span className="muted text-sm">
                  {p.correctCount}/{match.questionCount} correct
                </span>
              </div>
            ) : (
              <div key={i} />
            ),
          )}
        </div>
      </div>

      {match.status === 'active' ? (
        <Alert kind="info">Answers are revealed once the duel is finished.</Alert>
      ) : !match.review || match.review.length === 0 ? (
        <Alert kind="info">No answer review is available for this match.</Alert>
      ) : (
        <ol className="review-list" aria-label="Question review">
          {match.review.map((q) => {
            const mine = me ? q.answers[me.userId] : undefined;
            const theirs = opponent ? q.answers[opponent.userId] : undefined;
            return (
              <li key={q.index} className="card review-item">
                <div className="card-body stack">
                  <div className="row-between">
                    <span className="eyebrow">Question {q.index + 1}</span>
                    {isParticipant && (
                      <Tag tone={mine?.correct ? 'success' : 'error'}>
                        {mine ? (mine.correct ? <Check size={12} aria-hidden="true" /> : <X size={12} aria-hidden="true" />) : null}
                        {mine ? (mine.correct ? `Correct · +${mine.points}` : 'Incorrect') : 'No answer'}
                      </Tag>
                    )}
                  </div>
                  <h2 style={{ fontSize: 'var(--text-base)' }}>{q.text}</h2>
                  <ul className="review-options">
                    {q.options.map((opt, i) => {
                      const correct = q.correctIndex === i;
                      const pickedByMe = mine?.optionIndex === i;
                      const pickedByThem = theirs?.optionIndex === i;
                      return (
                        <li key={i} className={`review-option ${correct ? 'is-correct' : pickedByMe ? 'is-wrong' : ''}`}>
                          <span className="review-mark" aria-hidden="true">
                            {correct ? <Check size={16} /> : pickedByMe ? <X size={16} /> : null}
                          </span>
                          <span className="option-text">{opt}</span>
                          <span className="review-who">
                            {correct && <span className="visually-hidden">Correct answer. </span>}
                            {pickedByMe && <Tag tone="primary">you{mine ? ` · ${formatResponseTime(mine.timeMs)}` : ''}</Tag>}
                            {pickedByThem && <Tag tone="secondary">{opponent?.username}{theirs ? ` · ${formatResponseTime(theirs.timeMs)}` : ''}</Tag>}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  {q.explanation && <p className="muted text-sm">{q.explanation}</p>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
