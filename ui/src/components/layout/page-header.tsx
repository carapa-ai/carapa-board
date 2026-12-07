import { createContext, ReactNode, useContext } from 'react';
import { Menu, PanelLeftOpen } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { useStore } from '@/store';
import { shortcutHint } from '@/lib/platform';
import { cn } from '@/lib/utils';
import { HeaderUtilities } from '@/components/layout/header-utilities';

interface PageHeaderProps {
  icon?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  children?: ReactNode;
  className?: string;
  actionsClassName?: string;
}

// Pages rendered inside an overlay drop the global chrome (connection and
// notification cluster, menu and sidebar triggers) and the page title, because
// the overlay's own dialog title and close control already provide them.
export const PageHeaderEmbeddedContext = createContext(false);

export function PageHeader({
  icon,
  title,
  subtitle,
  children,
  className,
  actionsClassName,
}: PageHeaderProps) {
  const { t } = useTranslation('layout');
  const embedded = useContext(PageHeaderEmbeddedContext);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const setSidebarOpen = useStore((s) => s.setSidebarOpen);
  const desktopSidebarCollapsed = useStore((s) => s.desktopSidebarCollapsed);
  const setDesktopSidebarCollapsed = useStore(
    (s) => s.setDesktopSidebarCollapsed,
  );

  // An embedded header with no subtitle or actions would only be an empty bar.
  if (embedded && !subtitle && !children) return null;

  return (
    <header
      className={cn(
        'px-4 sm:px-6 border-b border-border bg-background sticky top-0 flex flex-col justify-between gap-4',
        // Embedded overlay headers stay compact, single-row from sm up and
        // below overlays. Standalone pages share the project Header's 56px
        // single-row baseline and z-30 stacking from md up (the desktop
        // breakpoint); below md they stack for mobile.
        embedded
          ? 'sm:flex-row sm:items-center py-4 z-10'
          : 'min-h-[56px] py-2.5 md:py-3 z-30',
        className,
        // A page-level className must not re-stack a standalone header into
        // two rows on desktop, and from md up every control must fit the
        // Header's 32px row (max-h-8 shrinks h-9 inputs and buttons instead of
        // clipping them). The cap starts at md so the max-md:size-9 mobile
        // triggers keep their full 36px height below md.
        !embedded && 'md:flex-row md:items-center md:[&_*]:max-h-8',
      )}
    >
      <div className="flex items-center gap-3 min-w-0">
        {!embedded && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="md:hidden shrink-0 max-md:size-9"
            onClick={() => setSidebarOpen(true)}
            aria-label={t('header.openMenu')}
            data-ui="open-menu-trigger"
            aria-expanded={sidebarOpen}
            aria-controls="global-sidebar"
          >
            <Menu className="size-5" />
          </Button>
        )}
        {!embedded && desktopSidebarCollapsed && (
          <Tooltip
            content={t('header.showSidebarHint', {
              shortcut: shortcutHint('B'),
            })}
            side="bottom"
            redundant={false}
          >
            <Button
              variant="ghost"
              size="icon-xs"
              className="hidden md:inline-flex shrink-0"
              aria-label={t('header.showSidebar')}
              aria-keyshortcuts="Control+B Meta+B"
              aria-expanded={false}
              aria-controls="global-sidebar"
              data-ui="global-sidebar-expand"
              onClick={() => setDesktopSidebarCollapsed(false)}
            >
              <PanelLeftOpen className="size-4" />
            </Button>
          </Tooltip>
        )}
        {!embedded && icon}
        {/* Subtitle sits beside the title from sm up; on phones it stacks
            under it. */}
        <div className="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
          {!embedded && (
            <div className="flex items-center gap-1.5 text-base sm:text-lg font-medium flex-wrap">
              {title}
            </div>
          )}
          {subtitle && (
            <p className="text-xs text-muted-foreground truncate max-w-[280px] xs:max-w-[360px] sm:max-w-[320px]">
              {subtitle}
            </p>
          )}
        </div>
      </div>

      {/* min-w-0 (not shrink-0) so a crowded actions row shrinks its flexible
          children instead of crushing the title or overflowing the bar. */}
      <div className="flex w-full min-w-0 items-center justify-end gap-2 sm:w-auto">
        {children && (
          <div
            className={cn(
              'flex min-w-0 flex-1 items-center gap-2 sm:flex-initial',
              actionsClassName,
            )}
          >
            {children}
          </div>
        )}
        {!embedded && <HeaderUtilities />}
      </div>
    </header>
  );
}
