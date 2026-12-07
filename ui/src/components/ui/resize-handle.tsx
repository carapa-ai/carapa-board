import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/**
 * Drag handle of a resizable pane. The visible line is 3px wide at the left
 * edge of an 8px grab strip, so the strip extends 5px away from a scrollbar
 * that sits left of the line. The caller positions it (`absolute`, offsets,
 * breakpoint visibility) and supplies `onPointerDown`.
 */
export function ResizeHandle({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      {...props}
      className={cn(
        'group/resize absolute top-0 z-10 h-full w-2 touch-none cursor-col-resize [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:inset-y-0 [@media(pointer:coarse)]:after:-inset-x-2',
        className,
      )}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-0 w-[3px] bg-border transition-colors group-hover/resize:bg-primary/50"
      />
    </div>
  );
}
