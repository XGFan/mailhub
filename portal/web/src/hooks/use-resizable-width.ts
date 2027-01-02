import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

/** Bounds for the draggable mail-list column (px). */
export const MIN_LIST_WIDTH = 320;
export const MAX_LIST_WIDTH = 720;
/** Step size (px) for keyboard nudging and single-pointer resize buttons. */
export const NUDGE_STEP = 24;

export function clampListWidth(n: number): number {
  return Math.min(MAX_LIST_WIDTH, Math.max(MIN_LIST_WIDTH, Math.round(n)));
}

export function stepListWidth(width: number, delta: number): number {
  return clampListWidth(width + delta);
}

export function readStoredWidth(storageKey: string, fallback: number): number {
  try {
    const raw = globalThis.localStorage?.getItem(storageKey);
    const n = raw ? Number(raw) : Number.NaN;
    return Number.isFinite(n) ? clampListWidth(n) : clampListWidth(fallback);
  } catch {
    return clampListWidth(fallback);
  }
}

export function writeStoredWidth(storageKey: string, width: number): void {
  try {
    globalThis.localStorage?.setItem(storageKey, String(clampListWidth(width)));
  } catch {
    // Private mode / disabled storage — the in-memory width still applies.
  }
}

/**
 * A persisted, pointer-draggable width for the mail-list column. The separator
 * calls `startResize` on pointer-down (window listeners then track the drag) and
 * `onSeparatorKeyDown` on arrow keys for keyboard accessibility; `narrow` and
 * `widen` expose single-pointer step controls; the width is written back to
 * localStorage whenever a drag settles or a step completes.
 */
export function useResizableWidth(storageKey: string, fallback: number) {
  const [width, setWidth] = useState<number>(() => readStoredWidth(storageKey, fallback));
  const [resizing, setResizing] = useState(false);
  const start = useRef({ x: 0, w: fallback });

  const startResize = useCallback(
    (e: ReactPointerEvent) => {
      e.preventDefault();
      start.current = { x: e.clientX, w: width };
      setResizing(true);
    },
    [width],
  );

  const nudge = useCallback((delta: number) => {
    setWidth((w) => stepListWidth(w, delta));
  }, []);

  const narrow = useCallback(() => {
    nudge(-NUDGE_STEP);
  }, [nudge]);

  const widen = useCallback(() => {
    nudge(NUDGE_STEP);
  }, [nudge]);

  const onSeparatorKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        narrow();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        widen();
      }
    },
    [narrow, widen],
  );

  useEffect(() => {
    if (!resizing) return;
    function onMove(e: PointerEvent) {
      setWidth(clampListWidth(start.current.w + (e.clientX - start.current.x)));
    }
    function onUp() {
      setResizing(false);
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    // A canceled pointer (touch interrupted, gesture, context menu) never fires
    // pointerup — treat it as a drag end so the UI can't get stuck mid-resize.
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [resizing]);

  // Persist the settled width (never mid-drag) — best-effort, ignore storage errors.
  useEffect(() => {
    if (resizing) return;
    writeStoredWidth(storageKey, width);
  }, [resizing, width, storageKey]);

  return { width, resizing, startResize, onSeparatorKeyDown, narrow, widen };
}
