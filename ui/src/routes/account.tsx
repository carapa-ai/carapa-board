import { useCallback, useMemo, useState } from 'react';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { UserCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/lib/auth';
import { PageHeader } from '@/components/layout/page-header';
import {
  SettingsTabNavigation,
  type SettingsTabDangerItem,
  type SettingsTabGroup,
} from '@/components/layout/settings-tab-navigation';
import { PinSettings } from '@/components/account/pin-settings';
import { PinVaultSettings } from '@/components/account/pin-vault-settings';
import { AccountDeletionCard } from '@/components/account/account-deletion-card';
import { DevicesTab } from '@/components/account/devices-tab';
import { ConnectAndroidCard } from '@/components/account/connect-android-card';
import { ConnectedClientsCard } from '@/components/account/connected-clients-card';
import { PreferencesCard } from '@/components/account/preferences-card';
import { RuntimeDefaultsCard } from '@/components/account/runtime-defaults-card';
import { AppearanceCard } from '@/components/account/appearance-card';
import { ThisDeviceCard } from '@/components/account/this-device-card';
import { WebPushCard } from '@/components/account/web-push-card';
import { QuietHoursCard } from '@/components/account/quiet-hours-card';
import { SecureImage } from '@/components/secure-image';
import { useMediaQuery } from '@/hooks/use-media-query';

const ACCOUNT_TAB_VALUES = [
  'general',
  'chat',
  'models',
  'security',
  'devices',
  'mcp-clients',
  'danger',
] as const;
type AccountTab = (typeof ACCOUNT_TAB_VALUES)[number];

function parseAccountTab(value: unknown): AccountTab {
  return (ACCOUNT_TAB_VALUES as readonly unknown[]).includes(value)
    ? (value as AccountTab)
    : 'general';
}

// Editable tabs stay mounted (forceMount) so switching away keeps unsaved
// drafts; they report their dirty state to the rail via onDirtyChange.
const TAB_CONTENT_CLASS = 'space-y-6 data-[state=inactive]:hidden';

function AccountPage() {
  const { t } = useTranslation('account');
  const user = useAuth((s) => s.user);
  const username = user?.username ?? null;
  const { tab: activeTab } = Route.useSearch();
  const navigate = useNavigate();
  // Matches the rail's `md:` breakpoint: arrow keys follow the layout.
  const railLayout = useMediaQuery('(min-width: 768px)');
  const [dirtyTabs, setDirtyTabs] = useState<ReadonlySet<string>>(new Set());

  const setTab = useCallback(
    (tab: string) => {
      void navigate({
        to: '/account',
        search: { tab: parseAccountTab(tab) },
        replace: true,
      });
    },
    [navigate],
  );

  const handleDirtyChange = useCallback(
    (tab: string) => (dirty: boolean) => {
      setDirtyTabs((prev) => {
        if (prev.has(tab) === dirty) return prev;
        const next = new Set(prev);
        if (dirty) next.add(tab);
        else next.delete(tab);
        return next;
      });
    },
    [],
  );

  const groups = useMemo<SettingsTabGroup[]>(
    () => [
      {
        key: 'account',
        label: t('nav.groups.account'),
        tabs: [
          {
            value: 'general',
            label: t('nav.tabs.general'),
            dirty: dirtyTabs.has('general'),
          },
          {
            value: 'chat',
            label: t('nav.tabs.chat'),
            dirty: dirtyTabs.has('chat'),
          },
          {
            value: 'models',
            label: t('nav.tabs.models'),
            dirty: dirtyTabs.has('models'),
          },
        ],
      },
      {
        key: 'access',
        label: t('nav.groups.access'),
        tabs: [
          { value: 'security', label: t('nav.tabs.security') },
          { value: 'devices', label: t('nav.tabs.devices') },
          { value: 'mcp-clients', label: t('nav.tabs.mcpClients') },
        ],
      },
    ],
    [t, dirtyTabs],
  );

  const deletionPending = !!user?.deletionRequestedAt;
  const dangerItem = useMemo<SettingsTabDangerItem>(
    () => ({
      value: 'danger',
      label: t('nav.tabs.danger'),
      ...(deletionPending
        ? {
            indicatorColor: 'var(--color-amber-500)',
            indicatorHint: t('nav.dangerPending'),
          }
        : {}),
    }),
    [t, deletionPending],
  );

  return (
    <div className="flex-1 h-full flex flex-col min-h-0">
      <PageHeader
        icon={
          user?.avatarUrl ? (
            <SecureImage
              src={user.avatarUrl}
              alt={user.displayName || username || t('title')}
              className="size-8 shrink-0 rounded-full object-cover ring-1 ring-border"
            />
          ) : (
            <div className="p-1.5 bg-primary/10 rounded-lg shrink-0">
              <UserCircle className="size-5 text-primary" />
            </div>
          )
        }
        title={
          <span className="font-semibold text-foreground">
            {user?.displayName || t('title')}
          </span>
        }
        subtitle={username ? t('signedInAs', { username }) : undefined}
      />

      <Tabs
        value={activeTab}
        onValueChange={setTab}
        orientation={railLayout ? 'vertical' : 'horizontal'}
        className="flex-1 min-h-0 min-w-0 flex flex-col md:flex-row"
      >
        <SettingsTabNavigation
          groups={groups}
          dangerItem={dangerItem}
          activeTab={activeTab}
          dataUiPrefix="account"
          unsavedHint={t('nav.unsaved')}
          className="max-md:px-4 max-md:pt-2"
        />

        <ScrollArea className="flex-1 min-h-0 min-w-0 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:!w-full">
          <div className="max-w-3xl mx-auto w-full p-4 sm:p-6">
            <TabsContent
              value="general"
              forceMount
              data-ui="account-tab-general"
              className={TAB_CONTENT_CLASS}
            >
              <AppearanceCard />
              <PreferencesCard
                section="profile"
                onDirtyChange={handleDirtyChange('general')}
              />
            </TabsContent>

            <TabsContent
              value="chat"
              forceMount
              data-ui="account-tab-chat"
              className={TAB_CONTENT_CLASS}
            >
              <PreferencesCard
                section="chat"
                onDirtyChange={handleDirtyChange('chat')}
              />
            </TabsContent>

            <TabsContent
              value="models"
              forceMount
              data-ui="account-tab-models"
              className={TAB_CONTENT_CLASS}
            >
              <RuntimeDefaultsCard
                onDirtyChange={handleDirtyChange('models')}
              />
            </TabsContent>

            <TabsContent
              value="security"
              data-ui="account-tab-security"
              className="space-y-6"
            >
              <PinSettings />
              <PinVaultSettings />
            </TabsContent>

            <TabsContent
              value="devices"
              data-ui="account-tab-devices"
              className="space-y-6"
            >
              <ThisDeviceCard />
              <WebPushCard />
              <QuietHoursCard />
              <DevicesTab />
              <ConnectAndroidCard />
            </TabsContent>

            <TabsContent
              value="mcp-clients"
              data-ui="account-tab-mcp-clients"
              className="space-y-6"
            >
              <ConnectedClientsCard />
            </TabsContent>

            <TabsContent
              value="danger"
              data-ui="account-tab-danger"
              className="space-y-6"
            >
              <AccountDeletionCard />
            </TabsContent>
          </div>
        </ScrollArea>
      </Tabs>
    </div>
  );
}

export const Route = createFileRoute('/account')({
  validateSearch: (search: Record<string, unknown>): { tab: AccountTab } => ({
    tab: parseAccountTab(search.tab),
  }),
  component: AccountPage,
});
