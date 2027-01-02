import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { cn } from '@/lib/utils';

type LiveRegionElement = 'div' | 'span' | 'p';

export interface LiveRegionProps extends Omit<ComponentPropsWithoutRef<'div'>, 'role'> {
  /** 'polite' uses role="status" + aria-live="polite"; 'assertive' uses role="alert" + aria-live="assertive". */
  politeness?: 'polite' | 'assertive';
  /** Whether assistive technologies announce the entire region on updates (default: true). */
  atomic?: boolean;
  /** Visually hide the region while keeping it mounted in the accessibility tree. */
  srOnly?: boolean;
  /** Underlying HTML element (default: 'div'). */
  as?: LiveRegionElement;
  children?: ReactNode;
}

/**
 * Persistent ARIA live region for announcing async loading, save, search count,
 * and error status updates without moving keyboard focus (WCAG 2.2 SC 4.1.3).
 */
export function LiveRegion({
  politeness = 'polite',
  atomic = true,
  srOnly = false,
  as: Component = 'div',
  className,
  children,
  ...props
}: LiveRegionProps) {
  const role = politeness === 'assertive' ? 'alert' : 'status';

  return (
    <Component
      role={role}
      aria-live={politeness}
      aria-atomic={atomic}
      className={cn(srOnly && 'sr-only', className)}
      {...props}
    >
      {children}
    </Component>
  );
}
