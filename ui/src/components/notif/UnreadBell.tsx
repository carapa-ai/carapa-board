import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  Bell,
  CircleHelp,
  ClipboardList,
  KanbanSquare,
  MessageSquare,
  Target,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  invalidateUnreadNotifications,
  useUnreadNotifications,
} from '@/hooks/use-unread-notifications';
import { useAttentionPartition } from '@/hooks/use-attention';
import {
  acknowledgeUnreadNotifications,
  type UnreadNotification,
} from '@/lib/api';
import { openNotification } from '@/lib/notification-overlay';
import { queryKeys } from '@/lib/query-keys';
import { cn, formatRelativeTime } from '@/lib/utils';

type UnreadData = { items: UnreadNotification[]; count: number };

function notificationIcon(it: UnreadNotification) {
  if (it.kind !== 'text') return CircleHelp;
  const url = it.action_url ?? '';
  if (url.startsWith('/objective/')) return Target;
  if (url.startsWith('/board/')) return KanbanSquare;
  if (url.startsWith('/chat/')) return MessageSquare;
  return it.kind === 'text' ? MessageSquare : ClipboardList;
}

// The bell lists only notifications that are not about a conversation or task
// (those live in the Now section). Objective notifications always stay here,
// even when the objective has a conversation row in Now. Opening one never acks it: the badge only
// decrements after the shared notification overlay submits or dismisses, which
// triggers the server-side `notification_acked` WS event and invalidates the
// unread query. "Dismiss all" acks just the notifications listed here.
export function UnreadBell() {
  const { t } = useTranslation('misc');
  const qc = useQueryClient();
  const { bellNotifications } = useAttentionPartition();
  const { isPending, isError, refetch } = useUnreadNotifications();
  // Forms wait for an answer, so they come first; each group is newest first.
  const forms = bellNotifications.filter((it) => it.kind !== 'text');
  const updates = bellNotifications.filter((it) => it.kind === 'text');
  const items = [...forms, ...updates];
  const [dismissingAll, setDismissingAll] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onVis = () => {
      if (!document.hidden) {
        qc.invalidateQueries({ queryKey: queryKeys.unreadNotifications });
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [qc]);

  const count = items.length;
  // Confirmations (mcp_elicitation) are answered in the overlay, not dismissed
  // here, so "Dismiss all" is only meaningful when other items remain.
  const hasDismissable = items.some((it) => it.kind !== 'mcp_elicitation');
  const badgeText = count > 99 ? '99+' : String(count);

  const dismissAll = async () => {
    if (dismissingAll || count === 0) return;
    const previous = qc.getQueryData<UnreadData>(queryKeys.unreadNotifications);
    const ids = items
      .filter((it) => it.kind !== 'mcp_elicitation')
      .map((it) => it.id);
    if (ids.length === 0) {
      setDismissingAll(false);
      return;
    }
    const idSet = new Set(ids);
    setDismissingAll(true);
    qc.setQueryData<UnreadData>(
      queryKeys.unreadNotifications,
      (old) =>
        old && {
          items: old.items.filter((it) => !idSet.has(it.id)),
          count: Math.max(0, old.count - ids.length),
        },
    );
    try {
      await acknowledgeUnreadNotifications(ids);
      setOpen(false);
    } catch (error) {
      if (previous) qc.setQueryData(queryKeys.unreadNotifications, previous);
      toast.error(
        t('notifications.dismissFailed', {
          error:
            error instanceof Error
              ? error.message
              : t('notifications.unknownError'),
        }),
      );
    } finally {
      setDismissingAll(false);
    }
  };

  const openFromBell = (it: UnreadNotification) => {
    invalidateUnreadNotifications(qc);
    openNotification(it.id);
  };

  const bellLabel = count
    ? t('notifications.bellCount', { count })
    : t('notifications.bellTitle');
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Tooltip content={bellLabel} side="bottom">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={bellLabel}
            className="relative max-md:size-9 md:h-8 md:w-8"
          >
            <Bell className="size-4" />
            {count > 0 && (
              <Badge
                variant="destructive"
                className={cn(
                  'absolute -top-1 -right-1 h-4 min-w-4 px-1 text-[10px] leading-none',
                )}
              >
                {badgeText}
              </Badge>
            )}
          </Button>
        </Tooltip>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-80 max-w-[calc(100vw-1rem)]"
        data-ui="notification-menu"
      >
        <div className="flex items-center justify-between gap-2 px-2 py-1.5">
          <DropdownMenuLabel className="p-0">
            {t('notifications.bellTitle')}
          </DropdownMenuLabel>
          {(hasDismissable || dismissingAll) && (
            <DropdownMenuItem
              disabled={dismissingAll}
              className="h-auto px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
              onSelect={(event) => {
                event.preventDefault();
                void dismissAll();
              }}
            >
              {dismissingAll
                ? t('notifications.dismissing')
                : t('notifications.dismissAll')}
            </DropdownMenuItem>
          )}
        </div>
        <DropdownMenuSeparator />
        {items.length === 0 && isPending ? (
          <div
            role="status"
            className="px-2 py-6 text-center text-xs text-muted-foreground"
          >
            {t('notifications.loadingList')}
          </div>
        ) : items.length === 0 && isError ? (
          <div role="alert" className="px-2 py-4 text-center text-xs">
            <p className="text-destructive">{t('notifications.loadError')}</p>
            <Button
              variant="outline"
              size="xs"
              className="mt-2"
              onClick={() => void refetch()}
            >
              {t('common:retry')}
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-muted-foreground">
            {t('notifications.empty')}
          </div>
        ) : (
          <div className="max-h-80 overflow-y-auto overscroll-contain">
            <NotificationGroup
              label={t('notifications.needsYou')}
              items={forms}
              onOpen={openFromBell}
            />
            <NotificationGroup
              label={t('notifications.updates')}
              items={updates}
              onOpen={openFromBell}
            />
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function NotificationGroup({
  label,
  items,
  onOpen,
}: {
  label: string;
  items: UnreadNotification[];
  onOpen: (it: UnreadNotification) => void;
}) {
  const { t } = useTranslation('misc');
  if (items.length === 0) return null;
  return (
    <div role="group" aria-label={label}>
      <DropdownMenuLabel className="text-[11px] uppercase tracking-wide text-muted-foreground">
        {label} ({items.length})
      </DropdownMenuLabel>
      {items.map((it) => {
        const Icon = notificationIcon(it);
        const needsAnswer = it.kind !== 'text';
        return (
          <DropdownMenuItem
            key={it.id}
            data-ui="notification-item"
            data-kind={needsAnswer ? 'needs-you' : 'update'}
            className="flex items-start gap-2 py-2"
            onSelect={() => onOpen(it)}
          >
            <Icon
              data-ui="notification-source-icon"
              className={cn(
                'mt-0.5 size-3.5 shrink-0',
                needsAnswer
                  ? 'text-amber-800 dark:text-amber-400'
                  : 'text-muted-foreground',
              )}
            />
            <div className="min-w-0 flex-1">
              <div
                className={cn(
                  'break-words text-xs',
                  needsAnswer ? 'font-semibold' : 'font-medium',
                )}
              >
                {it.kind === 'mcp_elicitation'
                  ? t('notifications.confirmationTitle')
                  : it.summary}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                {needsAnswer && (
                  <span className="font-medium text-amber-800 dark:text-amber-300">
                    {t('notifications.needsAnswer')}
                  </span>
                )}
                <time dateTime={it.created_at}>
                  {formatRelativeTime(it.created_at)}
                </time>
              </div>
            </div>
          </DropdownMenuItem>
        );
      })}
    </div>
  );
}
