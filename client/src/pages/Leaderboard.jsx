import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Trophy } from 'lucide-react';
import { errorMessage, leaderboardApi, qk } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Alert } from '@/components/ui/Alert';
import { ErrorState } from '@/components/ui/ErrorState';
import { Avatar, EmptyState, Pagination, Skeleton, Tabs, Tag } from '@/components/ui/Primitives';
import { formatXp, ordinal, winRate } from '@/lib/rank';

const LIMIT = 25;

function Medal({ position }) {
  if (position > 3) return <span className="mono pos">{position}</span>;
  const label = position === 1 ? 'Gold' : position === 2 ? 'Silver' : 'Bronze';
  return (
    <span className={`medal medal-${position}`} aria-label={`${ordinal(position)} place, ${label}`}>
      {position}
    </span>
  );
}

export function Leaderboard() {
  useDocumentTitle('Leaderboard');
  const { user } = useAuth();
  const [board, setBoard] = useState('global');
  const [page, setPage] = useState({ global: 1, weekly: 1 });
  const current = page[board];

  const global = useQuery({
    queryKey: qk.leaderboardGlobal(page.global),
    queryFn: () => leaderboardApi.global({ page: page.global, limit: LIMIT }),
    enabled: board === 'global',
    placeholderData: keepPreviousData,
  });
  const weekly = useQuery({
    queryKey: qk.leaderboardWeekly(page.weekly),
    queryFn: () => leaderboardApi.weekly({ page: page.weekly, limit: LIMIT }),
    enabled: board === 'weekly',
    placeholderData: keepPreviousData,
  });
  const active = board === 'global' ? global : weekly;

  const weekRange = weekly.data ? `${new Date(weekly.data.weekStart).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${new Date(weekly.data.weekEnd).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : '';

  const myEntry = board === 'global' ? global.data?.me : weekly.data?.me;
  const onBoard = board === 'global' ? global.data?.entries.some((e) => e.userId === user?.id) : weekly.data?.entries.some((e) => e.userId === user?.id);

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Rankings</p>
          <h1>Leaderboard</h1>
          <p>{board === 'global' ? 'Ranked by lifetime XP. Ties break on wins, then seniority.' : `XP earned from duels finished this ISO week${weekRange ? ` (${weekRange})` : ''}. Resets Monday 00:00 UTC.`}</p>
        </div>
        <Tabs
          label="Leaderboard type"
          value={board}
          onChange={setBoard}
          options={[
            { value: 'global', label: 'All time' },
            { value: 'weekly', label: 'This week' },
          ]}
        />
      </header>

      {myEntry && (
        <div className="card my-standing" data-testid="card-my-standing">
          <div className="card-body row-between" style={{ flexWrap: 'wrap' }}>
            <div className="row">
              <Avatar name={user?.username ?? 'You'} tone="primary" />
              <div>
                <div className="strong">Your standing</div>
                <div className="muted text-sm">
                  {ordinal(myEntry.position)} {board === 'global' ? 'overall' : 'this week'}
                  {!onBoard && ' · not on this page'}
                </div>
              </div>
            </div>
            <div className="row" style={{ gap: 'var(--space-6)' }}>
              <span className="stat-mini">
                <span className="eyebrow">{board === 'global' ? 'XP' : 'XP this week'}</span>
                <span className="mono strong">{formatXp(board === 'global' ? (myEntry.xp ?? 0) : (myEntry.xpEarned ?? 0))}</span>
              </span>
              <span className="stat-mini">
                <span className="eyebrow">Wins</span>
                <span className="mono strong">{myEntry.wins ?? 0}</span>
              </span>
            </div>
          </div>
        </div>
      )}

      {active.isError && active.data && <Alert kind="error">{errorMessage(active.error)}</Alert>}

      {active.isPending ? (
        <Skeleton block style={{ height: '24rem' }} />
      ) : active.isError && !active.data ? (
        <ErrorState error={active.error} onRetry={active.refetch} retrying={active.isFetching} />
      ) : (active.data?.entries.length ?? 0) === 0 ? (
        <div className="card">
          <EmptyState icon={<Trophy size={36} aria-hidden="true" />} title={board === 'weekly' ? 'Nobody has duelled this week' : 'The board is empty'} description={board === 'weekly' ? 'Finish one duel and you top the weekly board.' : 'Play a duel to put the first name here.'} action={<Link to="/play" className="btn btn-primary">Find a duel</Link>} />
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table leaderboard-table" aria-busy={active.isFetching || undefined}>
            <caption className="visually-hidden">{board === 'global' ? 'Global leaderboard ranked by lifetime XP' : `Weekly leaderboard for ${weekly.data?.weekKey ?? 'this week'}`}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ width: '4rem' }}>
                  Rank
                </th>
                <th scope="col">Player</th>
                {board === 'global' && <th scope="col">Tier</th>}
                <th scope="col" className="num">
                  {board === 'global' ? 'XP' : 'XP this week'}
                </th>
                <th scope="col" className="num">
                  Wins
                </th>
                <th scope="col" className="num">
                  Played
                </th>
                <th scope="col" className="num">
                  Win rate
                </th>
              </tr>
            </thead>
            <tbody>
              {board === 'global'
                ? global.data?.entries.map((e) => (
                    <tr key={e.userId} className={e.userId === user?.id ? 'is-me' : ''} data-testid={`row-leaderboard-${e.position}`}>
                      <td>
                        <Medal position={e.position} />
                      </td>
                      <td>
                        <Link to={e.userId === user?.id ? '/profile' : `/players/${e.userId}`} className="row player-cell">
                          <Avatar name={e.username} size="sm" tone={e.userId === user?.id ? 'primary' : 'neutral'} />
                          <span className="strong">{e.username}</span>
                          {e.userId === user?.id && <Tag tone="primary">you</Tag>}
                        </Link>
                      </td>
                      <td>
                        <Tag tone="outline">{e.tier}</Tag>
                      </td>
                      <td className="num mono strong">{formatXp(e.xp)}</td>
                      <td className="num mono">{e.wins}</td>
                      <td className="num mono">{e.matchesPlayed}</td>
                      <td className="num mono">{winRate(e.wins, e.matchesPlayed)}%</td>
                    </tr>
                  ))
                : weekly.data?.entries.map((e) => (
                    <tr key={e.userId} className={e.userId === user?.id ? 'is-me' : ''} data-testid={`row-leaderboard-${e.position}`}>
                      <td>
                        <Medal position={e.position} />
                      </td>
                      <td>
                        <Link to={e.userId === user?.id ? '/profile' : `/players/${e.userId}`} className="row player-cell">
                          <Avatar name={e.username} size="sm" tone={e.userId === user?.id ? 'primary' : 'neutral'} />
                          <span className="strong">{e.username}</span>
                          {e.userId === user?.id && <Tag tone="primary">you</Tag>}
                        </Link>
                      </td>
                      <td className="num mono strong">{formatXp(e.xpEarned)}</td>
                      <td className="num mono">{e.wins}</td>
                      <td className="num mono">{e.matchesPlayed}</td>
                      <td className="num mono">{winRate(e.wins, e.matchesPlayed)}%</td>
                    </tr>
                  ))}
            </tbody>
          </table>
        </div>
      )}

      {active.data && <Pagination page={current} limit={LIMIT} total={active.data.total} onChange={(p) => setPage((prev) => ({ ...prev, [board]: p }))} />}
    </div>
  );
}
