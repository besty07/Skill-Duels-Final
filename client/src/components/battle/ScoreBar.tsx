import { Check, WifiOff } from 'lucide-react';
import type { MatchPlayer } from '@/types';
import { Avatar } from '@/components/ui/Primitives';

interface ScoreBarProps {
  me: MatchPlayer | undefined;
  opponent: MatchPlayer | undefined;
  showAnswered: boolean;
  compact?: boolean;
}

function PlayerSide({ player, side, isMe, showAnswered }: { player: MatchPlayer | undefined; side: 'left' | 'right'; isMe: boolean; showAnswered: boolean }) {
  if (!player) {
    return (
      <div className={`score-side ${side}`}>
        <div className="skeleton" style={{ width: '6rem', height: '1.25rem' }} aria-hidden="true" />
      </div>
    );
  }
  return (
    <div className={`score-side ${side} ${isMe ? 'is-me' : 'is-them'}`}>
      <Avatar name={player.username} tone={isMe ? 'primary' : 'secondary'} />
      <div className="score-meta">
        <span className="score-name">
          {isMe ? 'You' : player.username}
          {!player.connected && (
            <span className="tag tag-error" style={{ marginLeft: 6 }}>
              <WifiOff size={11} aria-hidden="true" /> offline
            </span>
          )}
        </span>
        <span className="score-sub">
          {player.tier} · {player.correctCount} correct
          {showAnswered && player.answeredCurrent && (
            <span className="answered-flag">
              <Check size={12} aria-hidden="true" /> answered
            </span>
          )}
        </span>
      </div>
      <span className="score-value mono" data-testid={isMe ? 'score-me' : 'score-opponent'} aria-label={`${isMe ? 'Your' : `${player.username}'s`} score ${player.score}`}>
        {player.score}
      </span>
    </div>
  );
}

export function ScoreBar({ me, opponent, showAnswered, compact }: ScoreBarProps) {
  const lead = me && opponent ? me.score - opponent.score : 0;
  return (
    <div className={`score-bar ${compact ? 'is-compact' : ''}`}>
      <PlayerSide player={me} side="left" isMe showAnswered={showAnswered} />
      <div className="score-centre">
        <span className="vs mono">VS</span>
        {me && opponent && (
          <span className={`lead ${lead > 0 ? 'ahead' : lead < 0 ? 'behind' : ''}`}>{lead > 0 ? `+${lead} ahead` : lead < 0 ? `${Math.abs(lead)} behind` : 'level'}</span>
        )}
      </div>
      <PlayerSide player={opponent} side="right" isMe={false} showAnswered={showAnswered} />
    </div>
  );
}
