import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

type Variant = 'default' | 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
type Size = 'sm' | 'md' | 'lg';

interface BaseProps {
  variant?: Variant;
  size?: Size;
  block?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  iconOnly?: boolean;
}

export interface ButtonProps extends BaseProps, ButtonHTMLAttributes<HTMLButtonElement> {}

function classes({ variant = 'default', size = 'md', block, iconOnly }: BaseProps, extra?: string): string {
  return [
    'btn',
    variant !== 'default' ? `btn-${variant}` : '',
    size !== 'md' ? `btn-${size}` : '',
    block ? 'btn-block' : '',
    iconOnly ? 'btn-icon' : '',
    extra ?? '',
  ]
    .filter(Boolean)
    .join(' ');
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant, size, block, loading, icon, iconOnly, className, children, disabled, type = 'button', onClick, ...rest },
  ref,
) {
  // While loading the button stays focusable (so focus does not fall to <body>)
  // but ignores activation; `aria-disabled` + `aria-busy` describe the state.
  return (
    <button
      ref={ref}
      type={type}
      className={classes({ variant, size, block, iconOnly }, className)}
      disabled={disabled}
      aria-disabled={loading || disabled || undefined}
      aria-busy={loading || undefined}
      data-loading={loading || undefined}
      onClick={(e) => {
        if (loading) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      {...rest}
    >
      {loading ? <span className="spinner" aria-hidden="true" /> : icon}
      {children}
    </button>
  );
});

interface LinkButtonProps extends BaseProps {
  to: string;
  className?: string;
  children?: ReactNode;
  'data-testid'?: string;
  'aria-label'?: string;
  state?: unknown;
}

export function LinkButton({ to, className, children, icon, state, ...rest }: LinkButtonProps) {
  return (
    <Link to={to} state={state} className={classes(rest, className)} data-testid={rest['data-testid']} aria-label={rest['aria-label']}>
      {icon}
      {children}
    </Link>
  );
}
