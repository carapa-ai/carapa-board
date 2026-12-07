import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { Bookmark, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useMediaQuery } from '@/hooks/use-media-query';
import { usePromptBookmarks } from '@/hooks/use-prompt-bookmarks';
import { cn } from '@/lib/utils';
import type { ChatPromptNavItem } from '@/lib/api';

interface PreviewState {
  id: string;
  /** Vertical center of the preview card, in px from the rail's top. */
  top: number;
}

/** Bar width in px at distance 0..3 from the hovered tick (dock magnification). */
const MAGNIFIED_WIDTHS = [20, 16, 13, 10] as const;
const USER_BASE_WIDTH = 8;
const PERSONA_BASE_WIDTH = 6;
const ACTIVE_WIDTH = 16;

/**
 * Cancellation handle for a pending rail jump. The chat page checks it inside
 * its fetch/reveal loop, so a conversation switch or a second click on the
 * busy tick stops the jump before it scrolls.
 */
export type PromptJumpHandle = { cancelled: boolean };

/**
 * Prompt navigator rail: the ChatGPT-style minimap of a conversation. One
 * tick per prompt (user) and per persona message, pinned to the left edge of
 * the transcript viewport. Hover shows a preview card; clicking a tick asks
 * the chat page to reveal/fetch and scroll to that message.
 *
 * Rendered only by the conversation chat page (not task/objective/scheduled
 * or public transcript surfaces) and only from 640 px up.
 */
export function ChatPromptRail({
  items,
  projectId,
  conversationId,
  scrollRef,
  contentRef,
  onJumpToMessage,
}: {
  items: ChatPromptNavItem[];
  projectId: string;
  conversationId: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  /** Reveal (fetching older pages when needed) and scroll to the message. */
  onJumpToMessage: (
    messageId: string,
    jump: PromptJumpHandle,
  ) => Promise<boolean>;
}) {
  const { t } = useTranslation('chat-parts');
  const touchMode = useMediaQuery('(hover: none), (pointer: coarse)');

  const railRootRef = useRef<HTMLDivElement>(null);
  const railScrollRef = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bookmarkFilter, setBookmarkFilter] = useState(false);
  const { bookmarked, toggle: toggleBookmark } = usePromptBookmarks(
    projectId,
    conversationId,
  );
  const activeJumpRef = useRef<PromptJumpHandle | null>(null);
  const messageElCacheRef = useRef(new Map<string, HTMLElement>());

  const findMessageEl = useCallback(
    (id: string): HTMLElement | null => {
      const container = scrollRef.current;
      if (!container) return null;
      const cached = messageElCacheRef.current.get(id);
      if (cached?.isConnected) return cached;
      const el = container.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(id)}"]`,
      );
      if (el) messageElCacheRef.current.set(id, el);
      else messageElCacheRef.current.delete(id);
      return el;
    },
    [scrollRef],
  );

  // A conversation switch cancels any pending jump and resets the rail.
  useEffect(() => {
    if (activeJumpRef.current) activeJumpRef.current.cancelled = true;
    activeJumpRef.current = null;
    messageElCacheRef.current.clear();
    setActiveId(null);
    setPreview(null);
    setBusyId(null);
    setBookmarkFilter(false);
  }, [conversationId]);

  // Bookmarks whose message left the prompt index are neither shown nor
  // counted; they stay stored.
  const bookmarkedCount = useMemo(
    () => items.reduce((n, item) => n + (bookmarked.has(item.id) ? 1 : 0), 0),
    [items, bookmarked],
  );
  // The filter turns itself off when the last visible bookmark goes away.
  useEffect(() => {
    if (bookmarkFilter && bookmarkedCount === 0) setBookmarkFilter(false);
  }, [bookmarkFilter, bookmarkedCount]);
  const filterActive = bookmarkFilter && bookmarkedCount > 0;
  const visibleItems = useMemo(
    () =>
      filterActive ? items.filter((item) => bookmarked.has(item.id)) : items,
    [filterActive, items, bookmarked],
  );

  // Unmounting (conversation switch, fewer than two ticks) stops a pending
  // jump so its fetch loop never runs against another conversation.
  useEffect(
    () => () => {
      if (activeJumpRef.current) activeJumpRef.current.cancelled = true;
    },
    [],
  );

  // Scroll spy: the last prompt/persona message whose top is above the upper
  // third of the transcript viewport is the active tick. Only rendered
  // messages can be active. Passive scroll listener, rAF-throttled, plus a
  // ResizeObserver for content growth.
  useEffect(() => {
    const container = scrollRef.current;
    const content = contentRef.current;
    if (!container || !content) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const containerRect = container.getBoundingClientRect();
      // At the very end of the transcript the newest prompt is the one being
      // read, even when its bubble starts just below the upper-third line.
      const atEnd =
        container.scrollHeight - container.scrollTop - container.clientHeight <=
        80;
      const line = atEnd
        ? Number.POSITIVE_INFINITY
        : containerRect.top + container.clientHeight / 3;
      let nextActive: string | null = null;
      for (const item of items) {
        const el = findMessageEl(item.id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= line) nextActive = item.id;
        else break; // items are oldest-first, matching DOM order
      }
      setActiveId((prev) => (prev === nextActive ? prev : nextActive));
    };
    const schedule = () => {
      if (raf === 0) raf = requestAnimationFrame(update);
    };
    container.addEventListener('scroll', schedule, { passive: true });
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(schedule)
        : null;
    observer?.observe(content);
    observer?.observe(container);
    update();
    return () => {
      container.removeEventListener('scroll', schedule);
      if (raf !== 0) cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [scrollRef, contentRef, items, conversationId, findMessageEl]);

  // Keep the active tick inside the rail's own scroll range when the ticks
  // overflow the rail height.
  useEffect(() => {
    if (!activeId) return;
    const scroller = railScrollRef.current;
    if (!scroller) return;
    const tick = scroller.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(activeId)}"]`,
    );
    if (!tick) return;
    const tickTop = tick.offsetTop;
    const tickBottom = tickTop + tick.offsetHeight;
    if (
      tickTop < scroller.scrollTop ||
      tickBottom > scroller.scrollTop + scroller.clientHeight
    ) {
      scroller.scrollTop = Math.max(
        0,
        tickTop - scroller.clientHeight / 2 + tick.offsetHeight / 2,
      );
    }
  }, [activeId]);

  const showPreview = useCallback(
    (item: ChatPromptNavItem, tickEl: HTMLElement) => {
      const rail = railRootRef.current;
      if (!rail) return;
      const railRect = rail.getBoundingClientRect();
      const tickRect = tickEl.getBoundingClientRect();
      const center = tickRect.top - railRect.top + tickRect.height / 2;
      const top = Math.min(
        Math.max(center, 8),
        Math.max(8, railRect.height - 8),
      );
      setPreview({ id: item.id, top });
    },
    [],
  );

  const runJump = useCallback(
    async (item: ChatPromptNavItem) => {
      // A jump to another tick supersedes the pending one.
      if (activeJumpRef.current) activeJumpRef.current.cancelled = true;
      const jump: PromptJumpHandle = { cancelled: false };
      activeJumpRef.current = jump;
      setBusyId(item.id);
      setPreview(null);
      try {
        const found = await onJumpToMessage(item.id, jump);
        if (jump.cancelled) return;
        if (found) setActiveId(item.id);
      } finally {
        if (activeJumpRef.current === jump) activeJumpRef.current = null;
        if (!jump.cancelled) setBusyId(null);
      }
    },
    [onJumpToMessage],
  );

  const handleTickClick = useCallback(
    (item: ChatPromptNavItem, tickEl: HTMLElement) => {
      if (busyId === item.id) {
        // A second click cancels the pending jump.
        if (activeJumpRef.current) activeJumpRef.current.cancelled = true;
        activeJumpRef.current = null;
        setBusyId(null);
        return;
      }
      if (touchMode && preview?.id !== item.id) {
        // First tap on touch shows the preview; the jump happens from the
        // preview card (or a second tap on the same tick).
        showPreview(item, tickEl);
        return;
      }
      void runJump(item);
    },
    [busyId, touchMode, preview?.id, runJump, showPreview],
  );

  // Tapping anywhere outside the rail closes an open touch preview.
  useEffect(() => {
    if (!touchMode || !preview) return;
    const close = (event: PointerEvent) => {
      const rail = railRootRef.current;
      if (rail && !rail.contains(event.target as Node)) setPreview(null);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [touchMode, preview]);

  // Distance of every rendered tick from the hovered (mouse) or previewed
  // (touch) one drives the dock-style magnification.
  const hoverIndex = useMemo(
    () =>
      preview ? visibleItems.findIndex((item) => item.id === preview.id) : -1,
    [preview, visibleItems],
  );

  const previewItem = preview
    ? (visibleItems.find((item) => item.id === preview.id) ?? null)
    : null;
  const previewBookmarked = previewItem
    ? bookmarked.has(previewItem.id)
    : false;

  return (
    <div
      ref={railRootRef}
      data-ui="chat-prompt-rail"
      role="navigation"
      aria-label={t('promptRail.label')}
      className="pointer-events-none absolute inset-y-0 left-0 z-20 flex w-7 flex-col"
      onMouseLeave={() => {
        if (!touchMode) setPreview(null);
      }}
    >
      {bookmarkedCount > 0 && (
        <button
          type="button"
          data-ui="chat-prompt-rail-bookmark-filter"
          aria-pressed={filterActive}
          aria-label={t('promptRail.bookmarkFilter')}
          className="pointer-events-auto mx-auto mt-1 flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-amber-600 dark:aria-pressed:text-amber-500"
          onClick={() => {
            setPreview(null);
            setBookmarkFilter((on) => !on);
          }}
        >
          <Bookmark
            className={cn('size-3.5', filterActive && 'fill-current')}
            aria-hidden="true"
          />
        </button>
      )}
      <div
        ref={railScrollRef}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
        style={{ scrollbarWidth: 'none' }}
      >
        {/* my-auto centers the ticks when they fit; at overflow the auto
            margins collapse to 0 and the rail scrolls from the top. */}
        {/* While a preview is open the tick list gets a background panel
            above the bubbles, so the magnified bars stay readable over a
            bubble's left edge. */}
        <div
          data-ui="chat-prompt-rail-ticks"
          data-panel={preview ? 'true' : 'false'}
          className={cn(
            'my-auto flex w-full flex-col rounded-md py-1',
            preview &&
              'bg-background/90 shadow-sm ring-1 ring-border backdrop-blur-sm',
          )}
        >
          {visibleItems.map((item, index) => {
            const active = activeId === item.id;
            const isBookmarked = bookmarked.has(item.id);
            const busy = busyId === item.id;
            const isPersona = item.kind === 'persona';
            const distance =
              hoverIndex >= 0 && Math.abs(index - hoverIndex) < 4
                ? Math.abs(index - hoverIndex)
                : null;
            let barWidth = isPersona ? PERSONA_BASE_WIDTH : USER_BASE_WIDTH;
            if (distance !== null) barWidth = MAGNIFIED_WIDTHS[distance];
            if (active || busy) barWidth = Math.max(barWidth, ACTIVE_WIDTH);
            return (
              <button
                key={item.id}
                type="button"
                data-ui="chat-prompt-rail-tick"
                data-message-id={item.id}
                data-kind={item.kind}
                data-active={active ? 'true' : 'false'}
                data-bookmarked={isBookmarked ? 'true' : 'false'}
                data-hover-distance={distance ?? undefined}
                aria-label={
                  busy
                    ? `${item.preview} (${t('promptRail.loading')})`
                    : item.preview
                }
                aria-busy={busy || undefined}
                className="group pointer-events-auto relative flex h-1.5 w-full shrink-0 items-center justify-start pl-1 focus-visible:outline-none [@media(pointer:coarse)]:h-3"
                onClick={(event) => handleTickClick(item, event.currentTarget)}
                onMouseEnter={(event) => {
                  if (!touchMode) showPreview(item, event.currentTarget);
                }}
              >
                {/* The button is the full-width, taller hit area; the visible
                    bar stays thin, starts at the shared left inset and grows
                    to the right (20 px + inset fits the 28 px rail). */}
                <span
                  aria-hidden="true"
                  style={{ width: barWidth }}
                  className={cn(
                    'block h-[3px] rounded-full transition-[width,background-color] duration-150 motion-reduce:transition-none group-focus-visible:ring-2 group-focus-visible:ring-ring',
                    active
                      ? 'bg-primary'
                      : busy
                        ? 'bg-primary/70'
                        : isBookmarked
                          ? 'bg-amber-500'
                          : isPersona
                            ? 'bg-primary/50'
                            : distance === 0
                              ? 'bg-foreground/80'
                              : 'bg-muted-foreground/40',
                  )}
                />
                {busy && (
                  <Loader2
                    className="absolute left-[5px] top-1/2 size-3.5 -translate-y-1/2 animate-spin text-foreground"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>
      {previewItem && preview && (
        // The padding-left spacer belongs to the rail's DOM subtree, so the
        // pointer can travel from the tick into the card without closing it.
        <div
          className="pointer-events-auto absolute left-full z-30 max-w-[70vw] -translate-y-1/2 pl-1.5"
          style={{ top: preview.top }}
        >
          <div
            data-ui="chat-prompt-rail-preview"
            className="w-64 max-w-full rounded-lg border border-border bg-popover p-2 shadow-lg"
            onClick={() => void runJump(previewItem)}
          >
            <div className="flex items-start gap-1.5">
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 break-words text-xs font-medium text-foreground">
                  {previewItem.preview}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                  {previewItem.kind === 'persona'
                    ? (previewItem.senderName ?? '')
                    : (previewItem.replyPreview ?? '')}
                </p>
              </div>
              <button
                type="button"
                data-ui="chat-prompt-rail-bookmark"
                aria-pressed={previewBookmarked}
                aria-label={t('promptRail.bookmark')}
                className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-amber-600 dark:aria-pressed:text-amber-500"
                onClick={(event) => {
                  // Toggling never jumps to the message.
                  event.stopPropagation();
                  toggleBookmark(previewItem.id);
                }}
              >
                <Bookmark
                  className={cn('size-4', previewBookmarked && 'fill-current')}
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
