import type { HTMLAttributes, ReactNode } from 'react';
import { initials } from '@/lib/rank';

/* Avatar ----------------------------------------------------------- */
export function Avatar({ name, size = 'md', tone = 'neutral', className }: { name: string; size?: 'sm' | 'md' | 'lg' | 'xl'; tone?: 'neutral' | 'primary' | 'secondary'; className?: string }) {
  return (
    <span className={`avatar ${size !== 'md' ? `avatar-${size}` : ''} ${tone !== 'neutral' ? `avatar-${tone}` : ''} ${className ?? ''}`} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

/* Tag ---------------------------------------------------------------- */
export function Tag({ tone = 'neutral', children, className, ...rest }: { tone?: 'neutral' | 'primary' | 'secondary' | 'success' | 'error' | 'gold' | 'outline'; children: ReactNode } & HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={`tag ${tone !== 'neutral' ? `tag-${tone}` : ''} ${className ?? ''}`} {...rest}>
      {children}
    </span>
  );
}

/* Stat tile ---------------------------------------------------------- */
export function Stat({ label, value, meta, accent, testId }: { label: string; value: ReactNode; meta?: ReactNode; accent?: boolean; testId?: string }) {
  return (
    <div className={`stat ${accent ? 'stat-accent' : ''}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value" data-testid={testId}>
        {value}
      </span>
      {meta && <span className="stat-meta">{meta}</span>}
    </div>
  );
}

/* Progress ----------------------------------------------------------- */
export function Progress({ value, max = 1, label, tone = 'primary' }: { value: number; max?: number; label: string; tone?: 'primary' | 'secondary' }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div className={`progress ${tone === 'secondary' ? 'progress-secondary' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={label}>
      <div className="progress-bar" style={{ width: `${pct}%` }} />
    </div>
  );
}

/* Skeleton ----------------------------------------------------------- */
export function Skeleton({ lines = 3, block, style }: { lines?: number; block?: boolean; style?: React.CSSProperties }) {
  if (block) return <div className="skeleton skeleton-block" style={style} aria-hidden="true" />;
  return (
    <div aria-hidden="true" style={style}>
      {Array.from({ length: lines }).map((_, i) => (
        <div key={i} className="skeleton skeleton-text" />
      ))}
    </div>
  );
}

/* Empty state -------------------------------------------------------- */
export function EmptyState({ icon, title, description, action }: { icon?: ReactNode; title: string; description?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {action}
    </div>
  );
}

/* Spinner with label -------------------------------------------------- */
export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="row muted" role="status" style={{ justifyContent: 'center', padding: 'var(--space-8)' }}>
      <span className="spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

/* Tabs --------------------------------------------------------------- */
export function Tabs<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: ReactNode }>; label: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          className="tab"
          aria-selected={value === o.value}
          tabIndex={value === o.value ? 0 : -1}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
            e.preventDefault();
            const idx = options.findIndex((x) => x.value === value);
            const next = e.key === 'ArrowRight' ? (idx + 1) % options.length : (idx - 1 + options.length) % options.length;
            onChange(options[next].value);
            const el = (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined);
            el?.focus();
          }}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/* Pagination ---------------------------------------------------------- */
export function Pagination({ page, limit, total, onChange }: { page: number; limit: number; total: number; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages <= 1) return null;
  return (
    <nav className="row-between" aria-label="Pagination">
      <span className="text-sm muted">
        Page {page} of {pages}
      </span>
      <div className="row">
        <button type="button" className="btn btn-outline btn-sm" onClick={() => onChange(page - 1)} disabled={page <= 1}>
          Previous
        </button>
        <button type="button" className="btn btn-outline btn-sm" onClick={() => onChange(page + 1)} disabled={page >= pages}>
          Next
        </button>
      </div>
    </nav>
  );
}
