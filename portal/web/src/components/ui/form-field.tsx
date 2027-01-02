import { cloneElement, isValidElement, useId, type ReactElement, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface FormFieldControlProps {
  id: string;
  'aria-invalid': true | undefined;
  'aria-describedby': string | undefined;
}

export interface FormFieldProps {
  /** Optional explicit control id; falls back to a stable `useId()`. */
  id?: string;
  /** Visible label text; omit for inline controls that rely on `aria-label`. */
  label?: ReactNode;
  /** Additional classes for the `<label>` element. */
  labelClassName?: string;
  /** Optional hint text linked via `aria-describedby`. */
  hint?: ReactNode;
  /** Inline validation error; sets `aria-invalid="true"` and renders a `role="alert"` message. */
  error?: string | null;
  /** Wrapper className (defaults to `space-y-1.5`). */
  className?: string;
  /**
   * Either a single control element (cloned with `id`, `aria-invalid`, and `aria-describedby`)
   * or a render function receiving `{ id, 'aria-invalid', 'aria-describedby' }`.
   */
  children:
    | ReactElement<Partial<FormFieldControlProps>>
    | ((controlProps: FormFieldControlProps) => ReactNode);
}

/**
 * Shared accessible form-field wrapper linking label, optional hint, and inline
 * error messages to a control via stable `useId()` IDs, `aria-invalid`, and
 * `aria-describedby` (WCAG 2.2 SC 3.3.1).
 */
export function FormField({
  id,
  label,
  labelClassName,
  hint,
  error,
  className,
  children,
}: FormFieldProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const errorId = `${generatedId}-error`;
  const hintId = `${generatedId}-hint`;

  const hasError = Boolean(error);
  const describedBy =
    [hasError ? errorId : undefined, hint ? hintId : undefined].filter(Boolean).join(' ') ||
    undefined;

  const controlProps: FormFieldControlProps = {
    id: controlId,
    'aria-invalid': hasError ? true : undefined,
    'aria-describedby': describedBy,
  };

  let renderedControl: ReactNode;
  if (typeof children === 'function') {
    renderedControl = children(controlProps);
  } else if (isValidElement<Partial<FormFieldControlProps>>(children)) {
    const existingDescribedBy = children.props['aria-describedby'];
    const mergedDescribedBy =
      [existingDescribedBy, describedBy].filter(Boolean).join(' ') || undefined;
    renderedControl = cloneElement(children, {
      id: children.props.id ?? controlId,
      'aria-invalid': hasError ? true : children.props['aria-invalid'],
      'aria-describedby': mergedDescribedBy,
    });
  } else {
    renderedControl = children;
  }

  return (
    <div className={cn('space-y-1.5', className)}>
      {label !== undefined && label !== null && (
        <label htmlFor={controlId} className={cn('block text-sm font-medium', labelClassName)}>
          {label}
        </label>
      )}
      {renderedControl}
      {hasError && (
        <p id={errorId} role="alert" className="text-xs text-joy-err-text">
          {error}
        </p>
      )}
      {hint !== undefined && hint !== null && (
        <div id={hintId} className="text-xs text-joy-muted">
          {hint}
        </div>
      )}
    </div>
  );
}
