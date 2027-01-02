import { useCallback, useEffect, useRef } from 'react';

interface UsePaneFocusOptions {
  selectedId: string | null;
  isMobile: boolean;
  desktopCollapsed: boolean;
  itemCount: number;
  isLoading: boolean;
}

function isFocusableVisible(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  // Elements inside a `display: none` ancestor have null offsetParent.
  return el.offsetParent !== null || el === document.activeElement;
}

/**
 * Coordinates keyboard focus across the list and reading panes (WCAG 2.2 SC 2.4.3):
 * - Avoids stealing focus on initial page load or URL hash restore.
 * - Moves focus into the reading pane on mobile when opening a message.
 * - Restores focus to the message listbox (or search input when empty) on mobile Back,
 *   browser Back, or after deleting the active message(s) and closing a Radix Dialog.
 */
export function usePaneFocusRestoration({
  selectedId,
  isMobile,
  desktopCollapsed,
  itemCount,
  isLoading,
}: UsePaneFocusOptions) {
  const listRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const detailBackRef = useRef<HTMLButtonElement>(null);
  const expandListButtonRef = useRef<HTMLButtonElement>(null);

  // Initialize to the initial selectedId so initial mount / URL hash restore
  // never steals focus before user interaction.
  const prevSelectedIdRef = useRef<string | null>(selectedId);
  const pendingFocusAfterRemovalRef = useRef(false);

  const focusListOrFallback = useCallback(() => {
    if (desktopCollapsed && isFocusableVisible(expandListButtonRef.current)) {
      expandListButtonRef.current.focus();
      return;
    }
    if (isFocusableVisible(listRef.current)) {
      listRef.current.focus();
      return;
    }
    if (isFocusableVisible(searchInputRef.current)) {
      searchInputRef.current.focus();
    }
  }, [desktopCollapsed]);

  const scheduleFocusListOrFallback = useCallback(() => {
    requestAnimationFrame(() => {
      focusListOrFallback();
    });
  }, [focusListOrFallback]);

  /**
   * Called after a message is deleted or moved out of the current list.
   * Restores focus immediately and also guards against focus loss if the
   * subsequent refetch empties the list and unmounts the listbox.
   */
  const requestListFocusAfterRemoval = useCallback(() => {
    pendingFocusAfterRemovalRef.current = true;
    scheduleFocusListOrFallback();
  }, [scheduleFocusListOrFallback]);

  // Handle mobile pane transitions (open message, in-app Back, browser Back).
  useEffect(() => {
    const prev = prevSelectedIdRef.current;
    prevSelectedIdRef.current = selectedId;
    if (prev === selectedId) return;

    if (prev === null && selectedId !== null) {
      if (isMobile) {
        requestAnimationFrame(() => {
          if (isFocusableVisible(detailBackRef.current)) {
            detailBackRef.current.focus();
          }
        });
      }
      return;
    }

    if (prev !== null && selectedId === null) {
      scheduleFocusListOrFallback();
    }
  }, [selectedId, isMobile, scheduleFocusListOrFallback]);

  // If a removal triggered a refetch that emptied the list (unmounting the listbox)
  // or dropped focus to document.body, restore focus once loading settles.
  useEffect(() => {
    if (!pendingFocusAfterRemovalRef.current || isLoading) return;
    pendingFocusAfterRemovalRef.current = false;
    if (
      document.activeElement === null ||
      document.activeElement === document.body ||
      !document.activeElement.isConnected
    ) {
      scheduleFocusListOrFallback();
    }
  }, [itemCount, isLoading, scheduleFocusListOrFallback]);

  return {
    listRef,
    searchInputRef,
    detailBackRef,
    expandListButtonRef,
    focusListOrFallback,
    requestListFocusAfterRemoval,
  };
}
