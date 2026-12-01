import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Award, Flame, Swords } from 'lucide-react';
import { badgesApi, errorMessage, isApiError, profileApi, qk } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { useDocumentTitle } from '@/hooks/useDocumentTitle';
import { Alert } from '@/components/ui/Alert';
import { ErrorState } from '@/components/ui/ErrorState';
import { LinkButton } from '@/components/ui/Button';
import { Avatar, EmptyState, Progress, Skeleton, Stat, Tag } from '@/components/ui/Primitives';
import { BadgeGrid } from '@/components/BadgeGrid';
import { MatchRow } from '@/components/MatchRow';
import { accuracy, formatXp, ordinal, tierProgress, winRate } from '@/lib/rank';
import { formatDate } from '@/lib/time';

export function Profile() {
  const { userId } = useParams();
  const { user: me } = useAuth();
  const isSelf = !userId || userId === me?.id;

  const profile = useQuery({
    queryKey: isSelf ? qk.profile : ['profile', 'user', userId],
    queryFn: () => (isSelf ? profileApi.me() : profileApi.user(userId)),
  });
  const catalog = useQuery({ queryKey: qk.badges, queryFn: badgesApi.list });

  const user = profile.data?.user ?? (isSelf ? me : null);
  useDocumentTitle(user ? (isSelf ? 'Your profile' : user.username) : 'Profile');

  if (profile.isError && !profile.data) {
    if (!isApiError(profile.error) || profile.error.status !== 404) {
      return (
        <div className="page">
          <ErrorState title="Could not load this profile" error={profile.error} onRetry={profile.refetch} retrying={profile.isFetching} />
        </div>
      );
    }
    return (
      <div className="status-screen">
        <div className="inner">
          <span className="code">404</span>
          <h1>Player not found</h1>
          <p>{errorMessage(profile.error)}</p>
          <Link to="/leaderboard" className="btn btn-outline">
            Back to leaderboard
          </Link>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="page">
        <Skeleton lines={2} />
        <Skeleton block style={{ height: '20rem' }} />
      </div>
    );
  }

  const progress = tierProgress(user.xp);
  const weekly = profile.data?.weekly;
  const recent = profile.data?.recentMatches ?? [];
  const viewerId = me?.id ?? '';

  return (
    <div className="page">
      <header className="profile-head">
        <Avatar name={user.username} size="xl" tone={isSelf ? 'primary' : 'secondary'} />
        <div className="stack stack-sm" style={{ flex: 1, minWidth: 0 }}>
          <p className="eyebrow">{isSelf ? 'Your profile' : 'Player profile'}</p>
          <h1 className="truncate">{user.username}</h1>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            <Tag tone="gold">{user.rank.tier}</Tag>
            <span className="muted text-sm">
              {ordinal(user.rank.position)} overall · {formatXp(user.xp)} XP · joined {formatDate(user.createdAt)}
            </span>
          </div>
        </div>
        {isSelf ? (
          <LinkButton to="/play" variant="primary" icon={<Swords size={16} aria-hidden="true" />}>
            Find a duel
          </LinkButton>
        ) : null}
      </header>

      {profile.isError && profile.data && <Alert kind="error">{errorMessage(profile.error)}</Alert>}

      <section className="card">
        <div className="card-body stack">
          <div className="row-between" style={{ flexWrap: 'wrap' }}>
            <span className="strong">{progress.next ? `${progress.remaining.toLocaleString()} XP to ${progress.next}` : 'Master tier'}</span>
            <span className="muted text-sm">
              {weekly ? `+${formatXp(weekly.xpEarned)} XP this week · ${weekly.matchesPlayed} duel${weekly.matchesPlayed === 1 ? '' : 's'}` : ''}
            </span>
          </div>
          <Progress value={progress.progress} label={`Progress to ${progress.next ?? 'max tier'}`} />
        </div>
      </section>

      <section className="grid grid-stats" aria-label="Statistics">
        <Stat label="Duels" value={user.stats.matchesPlayed} meta={`${user.stats.wins}W · ${user.stats.losses}L · ${user.stats.draws}D`} />
        <Stat label="Win rate" value={`${winRate(user.stats.wins, user.stats.matchesPlayed)}%`} />
        <Stat label="Accuracy" value={`${accuracy(user.stats.correctAnswers, user.stats.questionsAnswered)}%`} meta={`${user.stats.correctAnswers} correct answers`} />
        <Stat label="Win streak" value={user.stats.currentWinStreak} meta={`Best ${user.stats.bestWinStreak}`} />
        <Stat
          label="Daily streak"
          value={
            <span className="row" style={{ gap: 6 }}>
              {user.stats.dailyStreak}
              {user.stats.dailyStreak >= 2 && (
                <>
                  <Flame size={18} aria-hidden="true" style={{ color: 'var(--color-primary)' }} />
                  <span className="visually-hidden">days, on a streak</span>
                </>
              )}
            </span>
          }
          meta={user.stats.lastPlayedAt ? `Last duel ${formatDate(user.stats.lastPlayedAt)}` : 'No duels yet'}
        />
      </section>

      <section className="page-section" aria-labelledby="badges-title">
        <div className="section-head">
          <h2 id="badges-title">Badges</h2>
          <span className="muted text-sm">
            {user.badges.length} of {catalog.data?.badges.length ?? '–'} earned
          </span>
        </div>
        {catalog.isPending ? (
          <Skeleton block style={{ height: '10rem' }} />
        ) : catalog.isError && !catalog.data ? (
          <>
            <ErrorState title="Could not load the badge list" error={catalog.error} onRetry={catalog.refetch} retrying={catalog.isFetching} />
            {user.badges.length > 0 && <BadgeGrid badges={user.badges} />}
          </>
        ) : (catalog.data?.badges.length ?? 0) === 0 && user.badges.length === 0 ? (
          <div className="card">
            <EmptyState icon={<Award size={32} aria-hidden="true" />} title="No badges yet" description="Badges are awarded automatically when a duel is finalised." />
          </div>
        ) : (
          <BadgeGrid badges={user.badges} catalog={catalog.data?.badges} />
        )}
      </section>

      <section className="page-section" aria-labelledby="recent-title">
        <div className="section-head">
          <h2 id="recent-title">Recent duels</h2>
          {isSelf && (
            <Link to="/history" className="btn-link text-sm">
              Full history
            </Link>
          )}
        </div>
        {recent.length === 0 ? (
          <div className="card">
            <EmptyState icon={<Swords size={32} aria-hidden="true" />} title="No duels yet" description={isSelf ? 'Your recent matches will show here.' : `${user.username} has not duelled yet.`} />
          </div>
        ) : (
          <ul className="match-list">
            {recent.map((m) => (
              <MatchRow key={m.id} match={m} userId={isSelf ? viewerId : user.id} />
            ))}
          </ul>
        )}
        {!isSelf && <Alert kind="info">Scores are shown from {user.username}'s point of view.</Alert>}
      </section>
    </div>
  );
}
