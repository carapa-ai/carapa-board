import { useSyncExternalStore } from 'react';
import { Capacitor } from '@capacitor/core';
import { Check, Globe, Wifi, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { UnreadBell } from '@/components/notif/UnreadBell';
import { Tooltip } from '@/components/ui/tooltip';
import { useStore } from '@/store';
import { cn } from '@/lib/utils';
import { useServerUrls } from '@/hooks/use-server-urls';
import { switchConnectionMode } from '@/hooks/use-network-detection';
import { getServerConfig, subscribeServerConfig } from '@/lib/api-config';
import {
  type ConnectionMode,
  getLastProbeResult,
  subscribeProbeResult,
} from '@/lib/network-detection';
import { uiLocale } from '@/lib/i18n';

const MODE_OPTIONS: { mode: ConnectionMode; labelKey: string }[] = [
  { mode: 'home', labelKey: 'headerUtilities.modeHome' },
  { mode: 'remote', labelKey: 'headerUtilities.modeRemote' },
];

function ConnectionMenu({
  connectionMode,
  children,
}: {
  connectionMode: ConnectionMode;
  children: React.ReactNode;
}) {
  const { t } = useTranslation('workspace');
  const probe = useSyncExternalStore(subscribeProbeResult, getLastProbeResult);
  const time = probe
    ? new Date(probe.at).toLocaleTimeString(uiLocale(), {
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
  const probeLine = !probe
    ? t('headerUtilities.lanPending')
    : probe.ok
      ? t('headerUtilities.lanReachable')
      : t('headerUtilities.lanFailed', { time, message: probe.message });

  return (
    <Popover>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="end" className="w-56" data-ui="connection-menu">
        {MODE_OPTIONS.map(({ mode, labelKey }) => (
          <button
            key={mode}
            type="button"
            className="flex w-full items-center justify-between rounded-sm px-2 py-1.5 text-sm hover:bg-accent"
            aria-pressed={connectionMode === mode}
            onClick={() => switchConnectionMode(mode)}
          >
            {t(labelKey)}
            {connectionMode === mode && <Check className="size-3.5" />}
          </button>
        ))}
        <p className="px-2 pt-1.5 text-xs text-muted-foreground">{probeLine}</p>
      </PopoverContent>
    </Popover>
  );
}

export function HeaderUtilities() {
  const { t } = useTranslation('workspace');
  const connectionMode = useStore((state) => state.connectionMode);
  const websocketConnected = useStore((state) => state.websocketConnected);
  const { singleServer } = useServerUrls();
  const serverConfig = useSyncExternalStore(
    subscribeServerConfig,
    getServerConfig,
  );
  // A single native server is never probed, so the stored mode can be stale:
  // show where that server is (Remote only when a Remote address is set).
  const shownMode =
    Capacitor.isNativePlatform() && singleServer
      ? serverConfig.remoteUrl
        ? 'remote'
        : 'home'
      : connectionMode;

  // On desktop web the healthy icon is non-interactive status noise, so it
  // stays muted; native apps keep the full color next to the switch menu.
  const quietHealthy = websocketConnected && !Capacitor.isNativePlatform();
  const healthyIconClass = (color: string) =>
    cn(
      'size-3.5',
      quietHealthy
        ? 'text-muted-foreground/70 group-hover:text-foreground'
        : color,
    );

  const connection = !websocketConnected
    ? {
        label: t('headerUtilities.realtimeDisconnected'),
        icon: <WifiOff className="size-3.5 text-red-600 dark:text-red-500" />,
      }
    : shownMode === 'home'
      ? {
          label: t('headerUtilities.connectedHome'),
          icon: (
            <Wifi
              className={healthyIconClass(
                'text-emerald-700 dark:text-emerald-500',
              )}
            />
          ),
        }
      : {
          label: t('headerUtilities.connectedAway'),
          icon: (
            <Globe
              className={healthyIconClass('text-blue-600 dark:text-blue-400')}
            />
          ),
        };

  return (
    <div className="ml-auto flex shrink-0 items-center gap-2">
      {/* Always visible, including on phones; only a lost connection gets a
          border so it stands out from the healthy state. */}
      <div
        className={cn(
          'flex items-center rounded-md p-0.5',
          !websocketConnected && 'border border-destructive/50',
        )}
      >
        {Capacitor.isNativePlatform() && !singleServer ? (
          // Touch only: no hover tooltip, the trigger opens the switch menu.
          <ConnectionMenu connectionMode={connectionMode}>
            <button
              type="button"
              className="flex items-center gap-1.5 px-1 py-1 sm:px-2"
              aria-label={t('headerUtilities.changeConnection', {
                label: connection.label,
              })}
            >
              {connection.icon}
            </button>
          </ConnectionMenu>
        ) : (
          <Tooltip content={connection.label} side="bottom">
            <div
              className={cn(
                'flex items-center gap-1.5 px-1 py-1 sm:px-2',
                quietHealthy && 'group',
              )}
              role="status"
              aria-label={connection.label}
            >
              {connection.icon}
            </div>
          </Tooltip>
        )}
      </div>
      <UnreadBell />
    </div>
  );
}
