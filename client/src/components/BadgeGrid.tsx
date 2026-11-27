import type { Badge } from '@/types';
import { formatDate } from '@/lib/time';

interface BadgeGridProps {
  badges: Badge[];
  /** Full catalog for locked/unlocked rendering; omit to show only earned ones. */
  catalog?: Badge[];
  compact?: boolean;
}

export function BadgeGrid({ badges, catalog, compact }: BadgeGridProps) {
  const earned = new Map(badges.map((b) => [b.key, b]));
  const list = catalog ?? badges;
  return (
    <ul className={`badge-grid ${compact ? 'badge-grid-compact' : ''}`} aria-label="Badges">
      {list.map((b) => {
        const got = earned.get(b.key);
        return (
          <li key={b.key} className={`badge-card ${got ? 'is-earned' : 'is-locked'}`} data-testid={`badge-${b.key}`}>
            <span className="badge-icon" aria-hidden="true">
              {b.icon}
            </span>
            <div className="badge-text">
              <span className="badge-name">
                {b.name}
                {!got && <span className="visually-hidden"> (locked)</span>}
              </span>
              <span className="badge-desc">{b.description}</span>
              {got?.earnedAt && !compact && <span className="badge-date">Earned {formatDate(got.earnedAt)}</span>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
