import { useEffect, useRef, useState } from 'react';
import { TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

export interface SettingsTabItem {
  value: string;
  label: string;
  /** Present means the tab's mode is switched off: dimmed with an "Off" cue. */
  offLabel?: string;
  offHint?: string;
  /** Unsaved draft edits in this tab. */
  dirty?: boolean;
  /** Validation error in this tab. */
  error?: boolean;
  /** Extra standalone indicator dot (e.g. a pending request), as a CSS color. */
  indicatorColor?: string;
  indicatorHint?: string;
}

export interface SettingsTabGroup {
  key: string;
  label: string;
  tabs: SettingsTabItem[];
}

export interface SettingsTabDangerItem {
  value: string;
  label: string;
  indicatorColor?: string;
  indicatorHint?: string;
}

interface SettingsTabNavigationProps {
  groups: readonly SettingsTabGroup[];
  /** Pinned at the bottom of the rail, separated by a border, from `md` up. */
  dangerItem?: SettingsTabDangerItem;
  activeTab: string;
  /** Builds the `data-ui` markers, e.g. "project-settings" or "account". */
  dataUiPrefix: string;
  /** aria hint read for a dirty tab. */
  unsavedHint?: string;
  /** aria hint read for a tab with an error. */
  errorHint?: string;
  className?: string;
}

const EDGE_PX = 8;
const FADE_CLASS =
  'pointer-events-none absolute inset-y-0 z-10 w-8 md:hidden from-background to-transparent';

/**
 * Grouped vertical rail from `md` up; a single scrollable row with edge fades
 * below it. One tablist serves both, so every tab exists exactly once.
 * Shared by the Project Settings dialog and the Account page.
 */
export function SettingsTabNavigation({
  groups,
  dangerItem,
  activeTab,
  dataUiPrefix,
  unsavedHint,
  errorHint,
  className,
}: SettingsTabNavigationProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ start: false, end: false });

  // Keep the active tab inside the strip. A no-op where the strip does not
  // scroll (the desktop rail lays out with `display: contents`, no box).
  const revealActiveTab = () => {
    const scroller = scrollerRef.current;
    const active = scroller?.querySelector<HTMLElement>(
      '[role="tab"][data-state="active"]',
    );
    if (!scroller || !active) return;
    const bounds = scroller.getBoundingClientRect();
    if (bounds.width === 0) return;
    const tab = active.getBoundingClientRect();
    if (tab.left < bounds.left) {
      scroller.scrollLeft += tab.left - bounds.left - EDGE_PX;
    } else if (tab.right > bounds.right) {
      scroller.scrollLeft += tab.right - bounds.right + EDGE_PX;
    }
  };

  // Identity of the rendered tab structure, so the observers re-attach when the
  // groups or the pinned danger item change (and not on every render).
  const structureKey =
    groups
      .map(
        (group) =>
          `${group.key}:${group.tabs.map((tab) => tab.value).join(',')}`,
      )
      .join('|') + `#${dangerItem?.value ?? ''}`;

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const updateFades = () =>
      setFade((prev) => {
        const start = scroller.scrollLeft > 1;
        const end =
          scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;
        return prev.start === start && prev.end === end ? prev : { start, end };
      });
    // The container is hidden until the content loads, and the rail becomes
    // a strip when the viewport narrows: whenever the strip or its tabs change
    // size, bring the active tab back into view and re-measure the fades.
    const onResize = () => {
      revealActiveTab();
      updateFades();
    };
    scroller.addEventListener('scroll', updateFades, { passive: true });
    const observer =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(onResize)
        : null;
    observer?.observe(scroller);
    if (scroller.firstElementChild)
      observer?.observe(scroller.firstElementChild);
    window.addEventListener('resize', onResize);
    updateFades();
    return () => {
      scroller.removeEventListener('scroll', updateFades);
      observer?.disconnect();
      window.removeEventListener('resize', onResize);
    };
    // revealActiveTab only reads refs and the DOM.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structureKey]);

  useEffect(revealActiveTab, [activeTab]);

  const renderTab = (tab: SettingsTabItem) => {
    const off = tab.offLabel !== undefined;
    const hintId = `${dataUiPrefix}-nav-${tab.value}-hint`;
    // Hidden description (the cue itself is decorative), so the tab keeps its
    // plain name for assistive tech and the state is read as its description.
    const hints = [
      off && tab.offHint,
      tab.dirty && unsavedHint,
      tab.error && errorHint,
      tab.indicatorHint,
    ].filter(Boolean);
    return (
      <TabsTrigger
        key={tab.value}
        value={tab.value}
        data-off={off ? '' : undefined}
        data-dirty={tab.dirty ? '' : undefined}
        data-error={tab.error ? '' : undefined}
        aria-describedby={hints.length ? hintId : undefined}
        className={cn(
          'md:w-full md:justify-between md:gap-2 md:px-2 md:py-1.5 md:text-left md:hover:bg-muted/60 md:data-[state=active]:bg-muted md:data-[state=active]:shadow-none',
          off && 'opacity-60 data-[state=active]:opacity-100',
        )}
      >
        {tab.label}
        {(off || tab.dirty || tab.error || tab.indicatorColor) && (
          <span className="ml-1.5 inline-flex items-center gap-1.5 md:ml-0">
            {off && (
              <span
                aria-hidden
                className="rounded-sm border border-border px-1 text-[10px] font-normal uppercase leading-4 tracking-wide"
              >
                {tab.offLabel}
              </span>
            )}
            {tab.dirty && (
              <span
                aria-hidden
                data-ui={`${dataUiPrefix}-nav-${tab.value}-unsaved`}
                className="size-1.5 rounded-full bg-muted-foreground"
              />
            )}
            {tab.error && (
              <span
                aria-hidden
                data-ui={`${dataUiPrefix}-nav-${tab.value}-error`}
                className="size-2 rounded-full bg-destructive"
              />
            )}
            {tab.indicatorColor && (
              <span
                aria-hidden
                data-ui={`${dataUiPrefix}-nav-${tab.value}-indicator`}
                className="size-1.5 rounded-full"
                style={{ backgroundColor: tab.indicatorColor }}
              />
            )}
            <span id={hintId} hidden>
              {hints.join(' ')}
            </span>
          </span>
        )}
      </TabsTrigger>
    );
  };

  return (
    <div
      data-ui={`${dataUiPrefix}-tab-navigation`}
      className={cn(
        'relative min-w-0 border-b border-border px-6 pt-3 pb-2 md:flex md:w-56 md:shrink-0 md:flex-col md:overflow-y-auto md:border-b-0 md:border-r md:px-3 md:py-4',
        className,
      )}
    >
      <div
        ref={scrollerRef}
        className="touch-pan-x overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:contents"
      >
        <TabsList className="h-auto w-max min-w-full justify-start gap-0.5 md:w-full md:min-w-0 md:flex-1 md:flex-col md:items-stretch md:gap-0 md:bg-transparent md:p-0">
          {groups.map((group) => (
            <div
              key={group.key}
              role="presentation"
              data-ui={`${dataUiPrefix}-nav-group-${group.key}`}
              className="contents md:flex md:flex-col md:gap-0.5 md:[&:not(:first-child)]:mt-4"
            >
              <div
                role="presentation"
                aria-hidden
                className="hidden px-2 pb-1 text-xs font-medium text-muted-foreground md:block"
              >
                {group.label}
              </div>
              {group.tabs.map(renderTab)}
            </div>
          ))}
          {dangerItem && (
            <div
              role="presentation"
              data-ui={`${dataUiPrefix}-nav-group-danger`}
              className="contents md:mt-auto md:block md:border-t md:border-border md:pt-3"
            >
              <TabsTrigger
                value={dangerItem.value}
                aria-describedby={
                  dangerItem.indicatorHint
                    ? `${dataUiPrefix}-nav-${dangerItem.value}-hint`
                    : undefined
                }
                className="md:w-full md:justify-start md:px-2 md:py-1.5 md:hover:bg-muted/60 md:data-[state=active]:bg-muted md:data-[state=active]:shadow-none data-[state=active]:text-destructive"
              >
                {dangerItem.label}
                {dangerItem.indicatorColor && (
                  <span className="ml-1.5 inline-flex items-center gap-1.5 md:ml-auto">
                    <span
                      aria-hidden
                      data-ui={`${dataUiPrefix}-nav-${dangerItem.value}-indicator`}
                      className="size-1.5 rounded-full"
                      style={{ backgroundColor: dangerItem.indicatorColor }}
                    />
                    {dangerItem.indicatorHint && (
                      <span
                        id={`${dataUiPrefix}-nav-${dangerItem.value}-hint`}
                        hidden
                      >
                        {dangerItem.indicatorHint}
                      </span>
                    )}
                  </span>
                )}
              </TabsTrigger>
            </div>
          )}
        </TabsList>
      </div>
      {fade.start && (
        <span
          aria-hidden
          data-ui={`${dataUiPrefix}-nav-fade-start`}
          className={cn(FADE_CLASS, 'left-0 bg-gradient-to-r')}
        />
      )}
      {fade.end && (
        <span
          aria-hidden
          data-ui={`${dataUiPrefix}-nav-fade-end`}
          className={cn(FADE_CLASS, 'right-0 bg-gradient-to-l')}
        />
      )}
    </div>
  );
}
