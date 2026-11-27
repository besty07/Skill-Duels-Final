import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import type { MatchSummary } from '@/types';
import { outcomeForSummary, outcomeLabel, splitPlayers } from '@/lib/results';
import { timeAgo } from '@/lib/time';
import { Avatar, Tag } from '@/components/ui/Primitives';

/** One row of match history. Outcome is conveyed by text + colour (never colour alone). */
export function MatchRow({ match, userId }: { match: MatchSummary; userId: string }) {
  const { me, opponent } = splitPlayers(match.players, userId);
  const outcome = match.status === 'abandoned' ? null : outcomeForSummary(match, userId);
  const tone = outcome === 'win' ? 'success' : outcome === 'loss' ? 'error' : 'neutral';
  const label = match.status === 'abandoned' ? 'Abandoned' : match.status === 'active' ? 'In progress' : outcomeLabel(outcome ?? 'draw');

  return (
    <li className="match-row" data-testid={`row-match-${match.id}`}>
      <Link to={match.status === 'active' ? `/battle/${match.id}` : `/matches/${match.id}`} className="match-row-link" aria-label={`${label} against ${opponent?.username ?? 'unknown'} in ${match.category.name}, ${me?.score ?? 0} to ${opponent?.score ?? 0}`}>
        <Tag tone={tone} className="match-outcome">
          {label}
        </Tag>
        <div className="match-vs">
          <Avatar name={opponent?.username ?? '?'} size="sm" tone="secondary" />
          <div className="truncate">
            <div className="strong truncate">vs {opponent?.username ?? 'Unknown'}</div>
            <div className="text-xs muted truncate">
              {match.category.name} · {match.questionCount} questions · {timeAgo(match.finishedAt ?? match.startedAt)}
              {match.endReason === 'forfeit' ? ' · forfeit' : ''}
            </div>
          </div>
        </div>
        <div className="match-score mono" aria-hidden="true">
          <span className={outcome === 'win' ? 'win' : ''}>{me?.score ?? 0}</span>
          <span className="faint">–</span>
          <span className={outcome === 'loss' ? 'loss' : ''}>{opponent?.score ?? 0}</span>
        </div>
        <div className="match-xp text-sm">{me ? `+${me.xpEarned} XP` : ''}</div>
        <ChevronRight size={16} aria-hidden="true" className="faint" />
      </Link>
    </li>
  );
}
