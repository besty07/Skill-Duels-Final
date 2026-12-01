import { useEffect } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Award, Flame, Swords, Trophy } from 'lucide-react';
import { errorMessage, leaderboardApi, profileApi, qk } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useSocket } from '@/context/SocketContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Alert } from '@/components/ui/Alert';
import { ErrorState } from '@/components/ui/ErrorState';
import { LinkButton } from '@/components/ui/Button';
import { Avatar, EmptyState, Progress, Skeleton, Stat, Tag } from '@/components/ui/Primitives';
import { MatchRow } from '@/components/MatchRow';
import { BadgeGrid } from '@/components/BadgeGrid';
import { formatXp, ordinal, tierProgress, winRate } from '@/lib/rank';

function streakHint(streak, lastPlayedAt) {
  const playedToday = typeof lastPlayedAt === 'number' && new Date(lastPlayedAt).toDateString() === new Date().toDateString();
  if (streak <= 0) return 'Play today to start one';
  if (playedToday) return streak >= 2 ? 'Safe for today — back tomorrow' : 'Started today — come back tomorrow';
  return streak >= 2 ? 'Play today to keep it alive' : 'Play today to extend it';
}

export function Dashboard() {
  useDocumentTitle('Dashboard');
  const { user, updateUser } = useAuth();
  const { activeMatchId } = useSocket();
  const location = useLocation();
  const welcome = Boolean(location.state?.welcome);

  const profile = useQuery({ queryKey: qk.profile, queryFn: profileApi.me });
  const top = useQuery({ queryKey: qk.leaderboardGlobal(1), queryFn: () => leaderboardApi.global({ page: 1, limit: 50 }) });

  // Keep the global auth user fresh with whatever the profile endpoint says.
  useEffect(() => {
    if (profile.data?.user) updateUser(profile.data.user);
  }, [profile.data?.user, updateUser]);

  // New players see the welcome flow first.
  if (user?.onboardingPending) return <Navigate to="/welcome" replace />;

  const u = profile.data?.user ?? user;
  if (!u) return null;

  const progress = tierProgress(u.xp);
  const weekly = profile.data?.weekly;
  const recent = profile.data?.recentMatches ?? [];
  const firstName = u.username;
  const topFive = top.data?.entries.slice(0, 5) ?? [];

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">{welcome ? 'Welcome to the arena' : 'Dashboard'}</p>
          <h1>{welcome ? `Good to have you, ${firstName}.` : `Back for more, ${firstName}?`}</h1>
          <p>{u.stats.matchesPlayed === 0 ? 'Your first duel sets your baseline. Pick a category and find an opponent.' : `You are ${ordinal(u.rank.position)} overall with ${formatXp(u.xp)} XP.`}</p>
        </div>
        <LinkButton to="/play" variant="primary" size="lg" icon={<Swords size={18} aria-hidden="true" />} data-testid="button-find-duel">
          Find a duel
        </LinkButton>
      </header>

      {activeMatchId && (
        <Alert kind="warning" role="status">
          <div className="row-between" style={{ flexWrap: 'wrap' }}>
            <span>
              <strong>You have a duel in progress.</strong> The clock keeps running while you are away.
            </span>
            <Link to={`/battle/${activeMatchId}`} className="btn btn-primary btn-sm">
              Rejoin now
            </Link>
          </div>
        </Alert>
      )}

      {profile.isError && profile.data && <Alert kind="error">{errorMessage(profile.error)}</Alert>}

      <section className="grid grid-stats" aria-label="Your standing">
        <Stat label="Lifetime XP" value={formatXp(u.xp)} meta={weekly ? `+${formatXp(weekly.xpEarned)} this week` : undefined} accent testId="text-xp" />
        <Stat label="Rank" value={u.rank.tier} meta={`${ordinal(u.rank.position)} of all players`} testId="text-rank" />
        <Stat label="Win rate" value={`${winRate(u.stats.wins, u.stats.matchesPlayed)}%`} meta={`${u.stats.wins}W · ${u.stats.losses}L · ${u.stats.draws}D`} />
        <Stat
          label="Daily streak"
          value={
            <span className="row" style={{ gap: 'var(--space-2)' }}>
              {u.stats.dailyStreak}
              {u.stats.dailyStreak >= 2 && (
                <>
                  <Flame size={20} aria-hidden="true" style={{ color: 'var(--color-primary)' }} />
                  <span className="visually-hidden">days, on a streak</span>
                </>
              )}
            </span>
          }
          meta={streakHint(u.stats.dailyStreak, u.stats.lastPlayedAt)}
        />
      </section>

      <section className="card tier-card" aria-labelledby="tier-progress-title">
        <div className="card-body stack">
          <div className="row-between" style={{ flexWrap: 'wrap' }}>
            <div>
              <h2 id="tier-progress-title" style={{ fontSize: 'var(--text-base)' }}>
                {progress.next ? `${progress.remaining.toLocaleString()} XP to ${progress.next}` : 'Top tier reached'}
              </h2>
              <p className="muted text-sm">
                {progress.next ? `${progress.tier} ${progress.floor.toLocaleString()} → ${progress.next} ${progress.ceiling?.toLocaleString()} XP` : 'You hold the Master tier. Defend it.'}
              </p>
            </div>
            <Tag tone="gold">{progress.tier}</Tag>
          </div>
          <Progress value={progress.progress} label={`Progress to ${progress.next ?? 'max tier'}`} />
        </div>
      </section>

      <div className="dash-grid">
        <section className="page-section" aria-labelledby="recent-title">
          <div className="section-head">
            <h2 id="recent-title">Recent duels</h2>
            <Link to="/history" className="btn-link text-sm">
              Full history
            </Link>
          </div>
          {profile.isPending ? (
            <Skeleton block style={{ height: '14rem' }} />
          ) : profile.isError && !profile.data ? (
            <ErrorState error={profile.error} onRetry={profile.refetch} retrying={profile.isFetching} />
          ) : recent.length === 0 ? (
            <div className="card">
              <EmptyState
                icon={<Swords size={36} aria-hidden="true" />}
                title="No duels yet"
                description="Your first match takes about two minutes. Win or lose, you earn XP for every correct answer."
                action={
                  <LinkButton to="/play" variant="primary">
                    Find an opponent
                  </LinkButton>
                }
              />
            </div>
          ) : (
            <ul className="match-list">
              {recent.map((m) => (
                <MatchRow key={m.id} match={m} userId={u.id} />
              ))}
            </ul>
          )}
        </section>

        <div className="stack stack-lg">
          <section className="page-section" aria-labelledby="badges-title">
            <div className="section-head">
              <h2 id="badges-title">Badges</h2>
              <Link to="/profile" className="btn-link text-sm">
                All badges
              </Link>
            </div>
            {u.badges.length === 0 ? (
              <div className="card">
                <EmptyState icon={<Award size={32} aria-hidden="true" />} title="No badges yet" description="Finish your first match to earn Debut. Win it for First Blood." />
              </div>
            ) : (
              <BadgeGrid badges={u.badges} compact />
            )}
          </section>

          <section className="page-section" aria-labelledby="top-title">
            <div className="section-head">
              <h2 id="top-title">Top players</h2>
              <Link to="/leaderboard" className="btn-link text-sm">
                Leaderboard
              </Link>
            </div>
            {top.isError && top.data && <Alert kind="error">{errorMessage(top.error)}</Alert>}
            {top.isError && !top.data ? (
              <ErrorState error={top.error} onRetry={top.refetch} retrying={top.isFetching} />
            ) : (
              <div className="card">
                {top.isPending ? (
                  <div className="card-body">
                    <Skeleton lines={5} />
                  </div>
                ) : topFive.length === 0 ? (
                  <EmptyState icon={<Trophy size={32} aria-hidden="true" />} title="Board is empty" description="Be the first name on it." />
                ) : (
                  <ol className="mini-board">
                    {topFive.map((e) => (
                      <li key={e.userId} className={e.userId === u.id ? 'is-me' : ''}>
                        <span className="pos mono">{e.position}</span>
                        <Avatar name={e.username} size="sm" tone={e.userId === u.id ? 'primary' : 'neutral'} />
                        <Link to={e.userId === u.id ? '/profile' : `/players/${e.userId}`} className="truncate strong">
                          {e.username}
                        </Link>
                        <span className="mono muted text-sm">{formatXp(e.xp)}</span>
                      </li>
                    ))}
                  </ol>
                )}
                <div className="card-footer" style={{ justifyContent: 'flex-start' }}>
                  <Link to="/leaderboard" className="btn-link text-sm row" style={{ gap: 'var(--space-1)' }}>
                    See the full board <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
