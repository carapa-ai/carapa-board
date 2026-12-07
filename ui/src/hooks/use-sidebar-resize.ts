import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';

export interface SidebarResizeConfig {
  /** localStorage key holding the width chosen by the last drag. */
  widthKey: string;
  minWidth: number;
  maxWidth: number;
  /** Width used while nothing valid is stored; `null` keeps the CSS default. */
  defaultWidth: number | null;
  /**
   * Pixels the sidebar may still grow before the area it shares the row with
   * drops below its minimum width. `Infinity` when that area is absent.
   */
  growRoom: (sidebar: HTMLElement) => number;
}

function readWidth(config: SidebarResizeConfig): number | null {
  try {
    const width = Number(window.localStorage.getItem(config.widthKey));
    return width >= config.minWidth && width <= config.maxWidth ? width : null;
  } catch {
    return null;
  }
}

/** Width saved by the last drag, or `fallback` when none is stored or valid. */
export function readStoredSidebarWidth<T extends number | null>(
  config: SidebarResizeConfig,
  fallback: T,
): number | T {
  return readWidth(config) ?? fallback;
}

function persistWidth(widthKey: string, width: number) {
  try {
    window.localStorage.setItem(widthKey, String(width));
  } catch {
    /* best effort */
  }
}

/**
 * Pointer-drag resize state for a desktop sidebar. The width chosen by the
 * last drag is stored in localStorage (shared by all projects) and restored on
 * the next load. `config` must be a module-level constant.
 */
export function useSidebarResize<T extends HTMLElement>(
  config: SidebarResizeConfig,
) {
  const [width, setWidth] = useState<number | null>(() =>
    readStoredSidebarWidth(config, config.defaultWidth),
  );
  const [isResizing, setIsResizing] = useState(false);
  const sidebarRef = useRef<T | null>(null);
  const activeResizeCleanupRef = useRef<(() => void) | null>(null);

  const stopResize = useCallback(() => {
    activeResizeCleanupRef.current?.();
  }, []);

  // Unmount mid-drag still releases the window listeners and the temporary
  // selection lock.
  useEffect(() => stopResize, [stopResize]);

  const startResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      const sidebar = sidebarRef.current;
      if (!sidebar || activeResizeCleanupRef.current) return;
      const resizeHandle = event.currentTarget;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startWidth = sidebar.getBoundingClientRect().width;
      let latestWidth = startWidth;
      const maxWidth = Math.max(
        config.minWidth,
        Math.min(config.maxWidth, startWidth + config.growRoom(sidebar)),
      );
      const onMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        latestWidth = Math.min(
          maxWidth,
          Math.max(config.minWidth, startWidth + moveEvent.clientX - startX),
        );
        setWidth(latestWidth);
      };
      const previousUserSelect = document.body.style.userSelect;
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        window.removeEventListener('blur', stopResize);
        resizeHandle.removeEventListener('lostpointercapture', onEnd);
        activeResizeCleanupRef.current = null;
        if (resizeHandle.hasPointerCapture(pointerId)) {
          resizeHandle.releasePointerCapture(pointerId);
        }
        document.body.style.userSelect = previousUserSelect;
        setIsResizing(false);
        if (latestWidth !== startWidth)
          persistWidth(config.widthKey, latestWidth);
      };
      const onEnd = (endEvent: PointerEvent) => {
        if (endEvent.pointerId === pointerId) stopResize();
      };
      resizeHandle.setPointerCapture(pointerId);
      activeResizeCleanupRef.current = cleanup;
      document.body.style.userSelect = 'none';
      setIsResizing(true);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
      window.addEventListener('blur', stopResize);
      resizeHandle.addEventListener('lostpointercapture', onEnd);
    },
    [config, stopResize],
  );

  return {
    width,
    isResizing,
    sidebarRef,
    startResize,
  };
}
