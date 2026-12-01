import { forwardRef, useId } from 'react';

function FieldShell({ id, label, hint, error, optional, children }) {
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

export const InputField = forwardRef(function InputField(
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

export const TextareaField = forwardRef(function TextareaField(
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

export const SelectField = forwardRef(function SelectField(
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
