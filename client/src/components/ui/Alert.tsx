import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type { ReactNode } from 'react';

type Kind = 'error' | 'success' | 'info' | 'warning';
const icons = { error: AlertCircle, success: CheckCircle2, info: Info, warning: AlertTriangle } as const;

export function Alert({ kind = 'info', children, role, className }: { kind?: Kind; children: ReactNode; role?: 'alert' | 'status'; className?: string }) {
  const Icon = icons[kind];
  return (
    <div className={`alert alert-${kind} ${className ?? ''}`} role={role ?? (kind === 'error' ? 'alert' : 'status')}>
      <Icon size={18} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}
