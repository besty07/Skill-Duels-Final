import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';

const icons = { error: AlertCircle, success: CheckCircle2, info: Info, warning: AlertTriangle };

export function Alert({ kind = 'info', children, role, className }) {
  const Icon = icons[kind];
  return (
    <div className={`alert alert-${kind} ${className ?? ''}`} role={role ?? (kind === 'error' ? 'alert' : 'status')}>
      <Icon size={18} aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}
