import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Award, Swords } from 'lucide-react';
import type { MatchResult, MatchState } from '@/types';
import { outcomeFor, outcomeHeadline, splitPlayers, tierChanged } from '@/lib/results';
import { formatXp } from '@/lib/rank';
import { Avatar, Tag } from '@/components/ui/Primitives';
import { BadgeGrid } from '@/components/BadgeGrid';

interface ResultPanelProps {
  result: MatchResult;
  state: MatchState | null;
  userId: string;
  matchId: string;
  categoryId?: string;
}

export function ResultPanel({ result, state, userId, matchId, categoryId }: ResultPanelProps) {
  const outcome = outcomeFor(result, userId);
  const { me, opponent } = splitPlayers(result.players, userId);
  const abandoned = result.endReason === 'abandoned';
  const iForfeited = result.endReason === 'forfeit' && outcome === 'loss';
  const headline = outcomeHeadline(outcome, result.endReason, iForfeited);
  const total = state?.questionCount ?? Math.max(me?.correctCount ?? 0, opponent?.correctCount ?? 0);
  const titleRef = useRef<HTMLHeadingElement>(null);

  // The question card has just unmounted (taking focus with it): land on the headline.
  useEffect(() => {
    const id = window.setTimeout(() => titleRef.current?.focus(), 60);
    return () => window.clearTimeout(id);
  }, []);

  return (
    <section className={`result result-${outcome}`} aria-labelledby="result-title" data-testid="result-panel">
      <div className="result-head">
        <p className="eyebrow">{result.endReason === 'completed' ? `Duel complete · ${state?.category.name ?? ''}` : result.endReason}</p>
        <h2 id="result-title" ref={titleRef} tabIndex={-1} data-testid="text-outcome">
          {headline}
        </h2>
        <p className="muted">
          {abandoned && 'Neither player answered a question, so this duel does not count. No XP or stats were recorded.'}
          {!abandoned && outcome === 'win' && !iForfeited && 'Clean work. Your XP and rank have been updated.'}
          {!abandoned && outcome === 'loss' && !iForfeited && 'Every duel still pays. Review the questions you missed and go again.'}
          {!abandoned && outcome === 'draw' && 'Identical scores — a rare thing. Both of you take draw XP.'}
          {iForfeited && 'You left the duel early. Participation XP still counts.'}
        </p>
      </div>

      <div className="result-scores" aria-label="Final score">
        <div className={`result-player ${outcome === 'win' ? 'is-winner' : ''}`}>
          <Avatar name={me?.username ?? 'You'} size="lg" tone="primary" />
          <span className="name">You</span>
          <span className="final mono" data-testid="score-final-me">
            {me?.score ?? 0}
          </span>
          <span className="muted text-sm">
            {me?.correctCount ?? 0}/{total} correct
          </span>
        </div>
        <span className="result-vs mono">{result.draw ? 'DRAW' : 'VS'}</span>
        <div className={`result-player ${outcome === 'loss' ? 'is-winner' : ''}`}>
          <Avatar name={opponent?.username ?? '?'} size="lg" tone="secondary" />
          <span className="name">{opponent?.username ?? 'Opponent'}</span>
          <span className="final mono" data-testid="score-final-opponent">
            {opponent?.score ?? 0}
          </span>
          <span className="muted text-sm">
            {opponent?.correctCount ?? 0}/{total} correct
          </span>
        </div>
      </div>

      {me && (
        <div className="result-xp card">
          <div className="card-body stack">
            <div className="row-between" style={{ flexWrap: 'wrap' }}>
              <div>
                <span className="eyebrow">XP earned</span>
                <div className="xp-total">
                  <span className="mono" data-testid="text-xp-earned">
                    +{me.xpEarned}
                  </span>
                  <span className="muted text-sm">
                    {formatXp(me.xpBefore)} → {formatXp(me.xpAfter)} XP
                  </span>
                </div>
              </div>
              <div className="row">
                <Tag tone={tierChanged(me) ? 'gold' : 'outline'}>
                  {tierChanged(me) ? (
                    <>
                      <ArrowUpRight size={12} aria-hidden="true" /> {me.tierBefore} → {me.tierAfter}
                    </>
                  ) : (
                    me.tierAfter
                  )}
                </Tag>
              </div>
            </div>
            <ul className="xp-breakdown">
              {me.xpBreakdown.map((b) => (
                <li key={b.key}>
                  <span>{b.label}</span>
                  <span className="mono">+{b.xp}</span>
                </li>
              ))}
            </ul>
            {me.newBadges.length > 0 && (
              <div className="stack stack-sm">
                <span className="eyebrow row" style={{ gap: 6 }}>
                  <Award size={14} aria-hidden="true" /> New badge{me.newBadges.length > 1 ? 's' : ''}
                </span>
                <BadgeGrid badges={me.newBadges} compact />
              </div>
            )}
          </div>
        </div>
      )}

      <div className="result-actions">
        <Link to={categoryId ? `/play/${categoryId}` : '/play'} className="btn btn-primary btn-lg" data-testid="button-play-again">
          <Swords size={18} aria-hidden="true" /> Duel again
        </Link>
        <Link to={`/matches/${matchId}`} className="btn btn-outline btn-lg" data-testid="button-review">
          Review answers
        </Link>
        <Link to="/dashboard" className="btn btn-ghost btn-lg">
          Dashboard
        </Link>
      </div>
    </section>
  );
}
