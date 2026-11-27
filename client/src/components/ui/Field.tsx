import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

interface FieldShellProps {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  optional?: boolean;
  children: (ids: { describedBy: string | undefined; errorId: string; hintId: string }) => ReactNode;
}

function FieldShell({ id, label, hint, error, optional, children }: FieldShellProps) {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  // The hint is hidden while an error is shown, so only reference ids that render.
  const describedBy = [hint && !error ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
        {optional && <span className="optional">(optional)</span>}
      </label>
      {children({ describedBy, errorId, hintId })}
      {hint && !error && (
        <div id={hintId} className="field-hint">
          {hint}
        </div>
      )}
      {error && (
        <div id={errorId} className="field-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

export interface InputFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  id?: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  optional?: boolean;
  trailing?: ReactNode;
}

export const InputField = forwardRef<HTMLInputElement, InputFieldProps>(function InputField(
  { id: idProp, label, hint, error, optional, trailing, className, ...rest },
  ref,
) {
  const autoId = useId();
  const id = idProp ?? `field-${autoId}`;
  return (
    <FieldShell id={id} label={label} hint={hint} error={error} optional={optional}>
      {({ describedBy }) =>
        trailing ? (
          <div className="input-with-action">
            <input ref={ref} id={id} className={`input ${className ?? ''}`} aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy} {...rest} />
            {trailing}
          </div>
        ) : (
          <input ref={ref} id={id} className={`input ${className ?? ''}`} aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy} {...rest} />
        )
      }
    </FieldShell>
  );
});

export interface TextareaFieldProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'> {
  id?: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  optional?: boolean;
}

export const TextareaField = forwardRef<HTMLTextAreaElement, TextareaFieldProps>(function TextareaField(
  { id: idProp, label, hint, error, optional, className, ...rest },
  ref,
) {
  const autoId = useId();
  const id = idProp ?? `field-${autoId}`;
  return (
    <FieldShell id={id} label={label} hint={hint} error={error} optional={optional}>
      {({ describedBy }) => (
        <textarea ref={ref} id={id} className={`textarea ${className ?? ''}`} aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy} {...rest} />
      )}
    </FieldShell>
  );
});

export interface SelectFieldProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id'> {
  id?: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  optional?: boolean;
}

export const SelectField = forwardRef<HTMLSelectElement, SelectFieldProps>(function SelectField(
  { id: idProp, label, hint, error, optional, className, children, ...rest },
  ref,
) {
  const autoId = useId();
  const id = idProp ?? `field-${autoId}`;
  return (
    <FieldShell id={id} label={label} hint={hint} error={error} optional={optional}>
      {({ describedBy }) => (
        <select ref={ref} id={id} className={`select ${className ?? ''}`} aria-invalid={error ? 'true' : undefined} aria-describedby={describedBy} {...rest}>
          {children}
        </select>
      )}
    </FieldShell>
  );
});
