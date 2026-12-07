import { useEffect, useRef, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchProviderAccounts,
  fetchRuntimeDefaults,
  fetchProviderUsage,
  type ProviderAccountUsage,
  type ProviderCredits,
  type ProviderApiSpend,
  type OpenRouterModelPrice,
  startProviderLogin,
  completeProviderLogin,
  cancelProviderLogin,
  updateProviderAccount,
  removeProviderAccount,
  reorderProviderAccounts,
  type ProviderAccountPatch,
  type ProviderAccountsView,
} from '@/lib/api';
import { FieldTrigger, Select, SelectItem } from '@/components/ui/select';
import { useAuth } from '@/lib/auth';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Tooltip } from '@/components/ui/tooltip';
import { cn, copyToClipboard } from '@/lib/utils';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { RuntimeHarnessIcon } from '@/components/chat/runtime-harness-icon';
import { ArrowDown, ArrowUp, Check, Coins, Copy } from 'lucide-react';
import { PageHeader } from '@/components/layout/page-header';
import { toast } from 'sonner';
import { pollUnlessError } from '@/lib/use-query-load-state';
import { useStore } from '@/store';
import { queryKeys } from '@/lib/query-keys';
import { confirmAction } from '@/components/confirm-dialog';
import { uiLocale } from '@/lib/i18n';

// Brand names are data. The "(key)" / "(token)" suffix is translated in providerName.
const names: Record<string, string> = {
  anthropic: 'Claude',
  codex: 'Codex / ChatGPT',
  antigravity: 'Antigravity / Google',
  meta: 'Meta / Muse Code',
  xai: 'xAI / Grok Build',
  cursor: 'Cursor',
  'mistral-vibe': 'Mistral Vibe',
  'mistral-eu': 'Mistral API',
  openrouter: 'OpenRouter',
  'anthropic-api': 'Anthropic API',
  'anthropic-admin': 'Anthropic Admin',
  openai: 'OpenAI API',
  google: 'Google Gemini API',
  nvidia: 'NVIDIA API',
  jev: 'Typesafe / Jev',
  gitlab: 'GitLab',
  github: 'GitHub',
};
// Providers connected by pasting an API key instead of signing in.
const keyProviders = new Set([
  'mistral-vibe',
  'mistral-eu',
  'openrouter',
  'anthropic-api',
  'anthropic-admin',
  'openai',
  'google',
  'nvidia',
  'jev',
  'gitlab',
  'github',
]);
// Code hosting accounts get their own tab, apart from inference providers.
type Section = 'inference' | 'code';
const codeHostProviders = new Set(['gitlab', 'github']);
// Code hosting accounts name their server; GitHub's usual one is filled in.
const hostField: Record<string, { name: string; placeholder: string }> = {
  gitlab: { name: 'GitLab', placeholder: 'https://gitlab.example.com' },
  github: { name: 'GitHub', placeholder: 'https://github.com' },
};
const sectionOf = (provider: string): Section =>
  codeHostProviders.has(provider) ? 'code' : 'inference';
const firstProvider: Record<Section, string> = {
  inference: 'codex',
  code: 'gitlab',
};
const icons: Record<string, string> = {
  anthropic: '/harness-icons/anthropic.svg',
  codex: '/harness-icons/codex.svg',
  antigravity: '/harness-icons/antigravity.svg',
  meta: '/harness-icons/meta.svg',
  xai: '/harness-icons/grok.svg',
  cursor: '/harness-icons/cursor.svg',
  'mistral-vibe': '/harness-icons/mistral.svg',
  'mistral-eu': '/harness-icons/mistral.svg',
  openrouter: '/harness-icons/openrouter.svg',
  'anthropic-api': '/harness-icons/anthropic.svg',
  'anthropic-admin': '/harness-icons/anthropic.svg',
  openai: '/harness-icons/codex.svg',
  google: '/harness-icons/antigravity.svg',
  nvidia: '/harness-icons/key.svg',
  jev: '/harness-icons/key.svg',
  gitlab: '/harness-icons/key.svg',
  github: '/harness-icons/key.svg',
};
const loginStates = new Set([
  'connected',
  'refreshPending',
  'loginRequired',
  'starting',
  'waiting',
  'authorizing',
  'failed',
  'expired',
]);
// Shown for the provider's own state; an unknown state renders nothing.
const stateText = (t: TFunction<'admin-providers'>, state: string) =>
  loginStates.has(state) ? t(`states.${state}`) : undefined;
// An account whose key is missing shows "Key required" instead of "Login required".
const accountStateText = (
  t: TFunction<'admin-providers'>,
  account: { provider: string; state: string },
) =>
  keyProviders.has(account.provider) && account.state === 'loginRequired'
    ? t('states.keyRequired')
    : stateText(t, account.state);
const providerName = (t: TFunction<'admin-providers'>, provider: string) => {
  const name = names[provider];
  if (!name) return undefined;
  const suffix = codeHostProviders.has(provider)
    ? 'token'
    : keyProviders.has(provider)
      ? 'key'
      : null;
  return suffix ? `${name} (${t(`providerSuffix.${suffix}`)})` : name;
};
// The CLI Box reports as not installed in the sandbox harness volume for a
// sign-in provider, or undefined when the provider can sign in (no field, no
// entry, installed, or an API-key provider). "harness" is shown as text only.
const missingLoginHarness = (
  view: ProviderAccountsView | undefined,
  provider: string,
): string | undefined => {
  if (keyProviders.has(provider)) return undefined;
  const entry = view?.loginHarnesses?.[provider];
  return entry && !entry.installed ? entry.harness : undefined;
};
const selectClass = 'w-full min-w-0';
function Label({
  children,
  htmlFor,
}: {
  children: React.ReactNode;
  htmlFor: string;
}) {
  return (
    <label htmlFor={htmlFor} className="text-sm font-medium">
      {children}
    </label>
  );
}

export function ProviderAccountsPage() {
  const { t } = useTranslation('admin-providers');
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const nowMs = useUtcDayTimestamp(isAdmin);
  const queryClient = useQueryClient();
  const openAdminOverlay = useStore((s) => s.openAdminOverlay);
  // Kept current by the runtime_catalog_changed event the board publishes.
  const runtimeDefaults = useQuery({
    queryKey: queryKeys.admin.runtimeDefaults,
    queryFn: fetchRuntimeDefaults,
    enabled: isAdmin,
  });
  const [section, setSection] = useState<Section>('inference');
  const [provider, setProvider] = useState(firstProvider.inference);
  const [label, setLabel] = useState('');
  const [client, setClient] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [workspaceId, setWorkspaceId] = useState('');
  const [host, setHost] = useState('');
  const usesKey = keyProviders.has(provider);
  const [editingId, setEditingId] = useState<string | null>(null);
  // The login box renders above the accounts list, often off screen: the
  // login the admin just started or resumed is scrolled into view.
  const [focusLoginId, setFocusLoginId] = useState<string | null>(null);
  const query = useQuery({
    queryKey: queryKeys.admin.providerAccounts,
    queryFn: fetchProviderAccounts,
    enabled: isAdmin,
    refetchInterval: pollUnlessError(3000),
    gcTime: 0,
  });
  // Balances read with a managed key appear on that account's row instead.
  const sharedOpenRouter = query.data?.accounts.some(
    (a) => a.provider === 'openrouter' && a.scope === 'shared',
  );
  // Without a shared admin key, the spend comes from the legacy Compose secret.
  const sharedAdminAccount = query.data?.accounts.some(
    (a) => a.provider === 'anthropic-admin' && a.scope === 'shared',
  );
  // An Anthropic API key and the admin key that reads its spend act as a pair:
  // the admin key is shown inside the API account with the same scope and client
  // instead of as an account of its own.
  const adminFor = (api: ProviderAccountsView['accounts'][number]) =>
    query.data?.accounts.find(
      (a) =>
        a.provider === 'anthropic-admin' &&
        a.scope === api.scope &&
        (a.client ?? '') === (api.client ?? ''),
    );
  const pairedAdminIds = new Set(
    (query.data?.accounts ?? [])
      .filter((a) => a.provider === 'anthropic-api')
      .map((a) => adminFor(a)?.id),
  );
  const visibleAccounts = (query.data?.accounts ?? []).filter(
    (a) => !pairedAdminIds.has(a.id),
  );
  // Project integrations (any service) are listed with the code hosting tokens.
  const sectionAccounts = visibleAccounts.filter(
    (a) => (a.scope === 'project' ? 'code' : sectionOf(a.provider)) === section,
  );
  const switchSection = (next: Section) => {
    setSection(next);
    if (sectionOf(provider) !== next) setProvider(firstProvider[next]);
  };
  // Box needs every account id: a hidden admin key follows its API key.
  const reorder = useMutation({
    mutationFn: (ids: string[]) => reorderProviderAccounts(ids),
    onMutate: () =>
      queryClient.cancelQueries({
        queryKey: queryKeys.admin.providerAccounts,
      }),
    onSuccess: (view) =>
      queryClient.setQueryData(queryKeys.admin.providerAccounts, view),
    onError: (error: Error) => {
      toast.error(error.message);
      void refresh();
    },
  });
  // Index and offset are positions in the open tab; the two accounts trade
  // places in the full order, so accounts of the other tab keep theirs.
  const moveAccount = (index: number, offset: -1 | 1) => {
    const order = [...visibleAccounts];
    const from = order.indexOf(sectionAccounts[index]);
    const to = order.indexOf(sectionAccounts[index + offset]);
    [order[from], order[to]] = [order[to], order[from]];
    const ids = new Set<string>();
    for (const account of order) {
      ids.add(account.id);
      if (account.provider === 'anthropic-api') {
        const admin = adminFor(account);
        if (admin) ids.add(admin.id);
      }
    }
    for (const account of query.data?.accounts ?? []) ids.add(account.id);
    reorder.mutate([...ids]);
  };
  const usageQuery = useQuery({
    queryKey: queryKeys.admin.providerUsage,
    queryFn: fetchProviderUsage,
    enabled: isAdmin && !!query.data,
    refetchInterval: 60_000,
    gcTime: 0,
  });
  // Each admin key reports its own spend; older Box versions report only the shared one.
  const spendFor = (admin: ProviderAccountsView['accounts'][number]) =>
    usageQuery.data?.apiSpendByAccount?.[admin.id] ??
    (admin.scope === 'shared' ? usageQuery.data?.apiSpend : undefined);
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: queryKeys.admin.providerAccounts,
    });
  // Box reports which sign-in CLIs the sandbox harness volume has; a missing
  // one can never start a login, so Connect stays disabled until it is there.
  const connectHarnessMissing = missingLoginHarness(query.data, provider);
  // The same notice shown with an existing account whose CLI is missing.
  // Project integrations have no sign-in button here, so no notice either.
  const harnessNotice = (account: ProviderAccountsView['accounts'][number]) => {
    if (account.scope === 'project') return null;
    const harness = missingLoginHarness(query.data, account.provider);
    return harness ? (
      <HarnessMissingNotice
        harness={harness}
        refresh={refresh}
        className="w-full"
      />
    ) : null;
  };
  const start = useMutation({
    mutationFn: startProviderLogin,
    onSuccess: (result) => {
      if (result.installed) {
        setApiKey('');
        setExpiresAt('');
        toast.success(t('connect.keySaved'));
      } else setFocusLoginId(result.id);
      return refresh();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  // A key cannot be renewed in place: reconnecting fills the form for a new one.
  const reconnectWithKey = (
    account: ProviderAccountsView['accounts'][number],
  ) => {
    setProvider(account.provider);
    setLabel(account.label);
    setClient(account.client ?? '');
    setApiKey('');
    setExpiresAt('');
    setWorkspaceId(account.workspaceId ?? '');
    setHost(account.host ? `https://${account.host}` : '');
    document.getElementById('provider-api-key')?.focus();
  };
  const showLogin = (id: string) => {
    setFocusLoginId(id);
    document
      .querySelector(`[data-login-id="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  const accountActions = (
    account: ProviderAccountsView['accounts'][number],
  ) => {
    // Box allows one open login per account; resume it instead of starting another.
    const pendingLogin = query.data?.logins.find(
      (login) => login.accountId === account.id,
    );
    // A project key is saved, edited and removed from its project's settings.
    if (account.scope === 'project')
      return (
        <span
          data-ui="provider-account-project-managed"
          className="text-xs text-muted-foreground"
        >
          {t('accounts.projectManaged')}
        </span>
      );
    return (
      <>
        <Button
          size="sm"
          variant="outline"
          disabled={start.isPending}
          onClick={() =>
            setEditingId(editingId === account.id ? null : account.id)
          }
        >
          {t('common:edit')}
        </Button>
        <Button
          size="sm"
          variant={account.state === 'loginRequired' ? 'default' : 'outline'}
          disabled={
            start.isPending ||
            missingLoginHarness(query.data, account.provider) !== undefined
          }
          onClick={() =>
            keyProviders.has(account.provider)
              ? reconnectWithKey(account)
              : pendingLogin
                ? showLogin(pendingLogin.id)
                : start.mutate({
                    provider: account.provider,
                    label: account.label,
                    scope: account.scope as 'shared' | 'client',
                    accountId: account.id,
                    ...(account.client ? { client: account.client } : {}),
                  })
          }
        >
          {pendingLogin ? t('accounts.continueLogin') : t('accounts.reconnect')}
        </Button>
      </>
    );
  };
  const usageKey = (
    api: ProviderAccountsView['accounts'][number],
    admin?: ProviderAccountsView['accounts'][number],
  ) =>
    admin && (
      <div
        data-ui="provider-usage-key"
        data-account-id={admin.id}
        className="w-full space-y-2 rounded-md border p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 break-words text-xs text-muted-foreground">
            {t('accounts.usageKey', { label: admin.label })}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <KeyStatusBadge account={admin} nowMs={nowMs} />
            <span className="text-xs text-muted-foreground">
              {accountStateText(t, admin)}
            </span>
            {accountActions(admin)}
          </div>
        </div>
        {editingId === admin.id && (
          <AccountEditForm
            account={admin}
            refresh={refresh}
            onDone={() => setEditingId(null)}
          />
        )}
        {spendFor(admin) && <ApiSpendRow inline spend={spendFor(admin)!} />}
      </div>
    );
  if (!isAdmin) return <div className="p-6">{t('page.adminRequired')}</div>;
  return (
    <div
      className="flex min-w-0 flex-1 flex-col overflow-hidden"
      id="provider-accounts"
    >
      <PageHeader title={t('page.title')} subtitle={t('page.subtitle')} />
      <div className="flex-1 overflow-auto p-4 sm:p-6">
        <div className="mx-auto max-w-3xl space-y-4">
          <p className="text-sm text-muted-foreground">{t('page.intro')}</p>
          {!!runtimeDefaults.data?.automaticDefaults.length && (
            <div
              data-ui="provider-accounts-automatic-defaults"
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 p-3 text-sm"
            >
              <span>{t('page.automaticDefaults')}</span>
              <Button
                variant="outline"
                size="sm"
                data-ui="provider-accounts-review-defaults"
                onClick={() => openAdminOverlay('runtime-defaults')}
              >
                {t('page.reviewDefaults')}
              </Button>
            </div>
          )}
          {query.isLoading && <p role="status">{t('page.loading')}</p>}
          {query.error && (
            <Card>
              <CardContent className="space-y-3 p-4">
                <p role="alert" className="text-sm text-destructive">
                  {query.error.message}
                </p>
                <Button variant="outline" onClick={() => query.refetch()}>
                  {t('common:retry')}
                </Button>
              </CardContent>
            </Card>
          )}
          {query.data && (
            <Tabs
              id="provider-account-sections"
              value={section}
              onValueChange={(value) => switchSection(value as Section)}
            >
              <TabsList>
                <TabsTrigger
                  value="inference"
                  data-ui="provider-account-section"
                  data-section="inference"
                >
                  {t('page.tabInference')}
                </TabsTrigger>
                <TabsTrigger
                  value="code"
                  data-ui="provider-account-section"
                  data-section="code"
                >
                  {t('page.tabCode')}
                </TabsTrigger>
              </TabsList>
              <TabsContent value={section} className="mt-4 space-y-4">
                <Card data-ui="provider-account-connect">
                  <CardContent className="space-y-4 p-4">
                    <CardTitle className="text-base">
                      {t('connect.title')}
                    </CardTitle>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor="provider-name">
                          {t('connect.provider')}
                        </Label>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <FieldTrigger
                              id="provider-name"
                              className={selectClass}
                            >
                              <RuntimeHarnessIcon
                                icon={icons[provider]}
                                className="size-4 shrink-0"
                              />
                              <span className="min-w-0 flex-1 truncate">
                                {providerName(t, provider)}
                              </span>
                            </FieldTrigger>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="start"
                            className="w-(--radix-dropdown-menu-trigger-width)"
                          >
                            {Object.entries(names)
                              .filter(([key]) => sectionOf(key) === section)
                              .map(([key]) => (
                                <DropdownMenuItem
                                  key={key}
                                  data-ui="provider-option"
                                  data-provider={key}
                                  onSelect={() => {
                                    setProvider(key);
                                    if (key === 'github' && !host.trim())
                                      setHost('https://github.com');
                                  }}
                                >
                                  <RuntimeHarnessIcon
                                    icon={icons[key]}
                                    className="size-4 shrink-0"
                                  />
                                  {providerName(t, key)}
                                </DropdownMenuItem>
                              ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="provider-label">
                          {t('connect.accountLabel')}
                        </Label>
                        <Input
                          id="provider-label"
                          value={label}
                          maxLength={80}
                          placeholder={t('connect.accountLabelPlaceholder')}
                          onChange={(e) => setLabel(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="provider-scope">
                        {t('connect.useFor')}
                      </Label>
                      <Select
                        id="provider-scope"
                        className={selectClass}
                        value={client}
                        onValueChange={(nextValue) => setClient(nextValue)}
                      >
                        <SelectItem value="">
                          {t('connect.scopeShared')}
                        </SelectItem>
                        {query.data.clients.map((c) => (
                          <SelectItem key={c.name} value={c.name}>
                            {c.name} —{' '}
                            {c.isolation === 'strict'
                              ? t('connect.isolationStrict')
                              : t('connect.isolationClient')}
                          </SelectItem>
                        ))}
                      </Select>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {usesKey ? t('connect.helpKey') : t('connect.helpLogin')}{' '}
                      {t('connect.helpRoutes')}
                    </p>
                    {usesKey && (
                      <>
                        <div className="space-y-2">
                          <Label htmlFor="provider-api-key">
                            {section === 'code'
                              ? t('connect.accessToken')
                              : t('connect.apiKey')}
                          </Label>
                          <Input
                            id="provider-api-key"
                            type="password"
                            autoComplete="off"
                            value={apiKey}
                            maxLength={4096}
                            onChange={(e) => setApiKey(e.target.value)}
                          />
                          <p className="text-xs text-muted-foreground">
                            {t(`keyHelp.${provider}`)}
                          </p>
                        </div>
                        <div className="space-y-2">
                          <Label htmlFor="provider-expires-at">
                            {t('connect.keyExpiresOn')}
                          </Label>
                          <Input
                            id="provider-expires-at"
                            type="date"
                            value={expiresAt}
                            onChange={(e) => setExpiresAt(e.target.value)}
                          />
                        </div>
                      </>
                    )}
                    {codeHostProviders.has(provider) && (
                      <div className="space-y-2">
                        <Label htmlFor="provider-host">
                          {t('connect.hostLabel', {
                            name: hostField[provider].name,
                          })}
                        </Label>
                        <Input
                          id="provider-host"
                          value={host}
                          maxLength={260}
                          placeholder={hostField[provider].placeholder}
                          onChange={(e) => setHost(e.target.value)}
                        />
                      </div>
                    )}
                    {provider === 'anthropic-api' && (
                      <div className="space-y-2">
                        <Label htmlFor="provider-workspace">
                          {t('connect.workspaceId')}
                        </Label>
                        <Input
                          id="provider-workspace"
                          value={workspaceId}
                          maxLength={71}
                          placeholder="wrkspc_…"
                          onChange={(e) => setWorkspaceId(e.target.value)}
                        />
                      </div>
                    )}
                    {provider === 'antigravity' && (
                      <p className="text-xs text-muted-foreground">
                        {t('connect.antigravityHint')}
                      </p>
                    )}
                    {connectHarnessMissing && (
                      <HarnessMissingNotice
                        harness={connectHarnessMissing}
                        refresh={refresh}
                      />
                    )}
                    <Button
                      disabled={
                        !label.trim() ||
                        (usesKey && !apiKey.trim()) ||
                        (codeHostProviders.has(provider) && !host.trim()) ||
                        connectHarnessMissing !== undefined ||
                        start.isPending
                      }
                      onClick={() => {
                        start.mutate({
                          provider,
                          label,
                          scope: client ? 'client' : 'shared',
                          ...(client ? { client } : {}),
                          ...(usesKey ? { apiKey: apiKey.trim() } : {}),
                          ...(usesKey && expiresAt ? { expiresAt } : {}),
                          ...(codeHostProviders.has(provider)
                            ? { host: host.trim() }
                            : {}),
                          ...(provider === 'anthropic-api' && workspaceId.trim()
                            ? { workspaceId: workspaceId.trim() }
                            : {}),
                        });
                      }}
                    >
                      {start.isPending
                        ? usesKey
                          ? t('connect.checkingKey')
                          : t('connect.starting')
                        : usesKey
                          ? t('connect.saveKey')
                          : t('connect.connect')}
                    </Button>
                  </CardContent>
                </Card>
                {query.data.logins
                  .filter((login) => sectionOf(login.provider) === section)
                  .map((login) => (
                    <LoginCard
                      key={login.id}
                      login={login}
                      refresh={refresh}
                      focused={login.id === focusLoginId}
                    />
                  ))}
                <Card>
                  <CardContent className="space-y-4 p-4">
                    <CardTitle className="text-base">
                      {t('accounts.title')}
                    </CardTitle>
                    {!sectionAccounts.length && (
                      <p className="text-sm text-muted-foreground">
                        {t('accounts.empty')}
                      </p>
                    )}
                    {sectionAccounts.map((account, index) => (
                      <div
                        key={account.id}
                        data-ui="provider-account"
                        data-account-id={account.id}
                        className="flex flex-wrap items-center justify-between gap-2 border-t pt-3"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <RuntimeHarnessIcon
                            icon={icons[account.provider]}
                            className="size-6 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                              <p className="min-w-0 break-words text-sm font-medium">
                                {account.label}
                                {(account.tier ||
                                  account.capacity !== undefined) && (
                                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                                    {[
                                      account.tier,
                                      account.capacity !== undefined &&
                                        t('accounts.capacity', {
                                          value: account.capacity,
                                        }),
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </span>
                                )}
                              </p>
                              <KeyStatusBadge account={account} nowMs={nowMs} />
                            </div>
                            <p className="break-words text-xs text-muted-foreground">
                              {providerName(t, account.provider) ??
                                t('accounts.serviceIntegration')}{' '}
                              ·{' '}
                              {account.scope === 'shared'
                                ? t('connect.scopeShared')
                                : account.scope === 'project'
                                  ? `${t('accounts.projectScope', { stack: account.project?.stack, instance: account.project?.instance })}${account.route ? ` · /${account.route}` : ''}`
                                  : account.client}
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                          <div className="flex items-center">
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              data-ui="provider-account-move-up"
                              aria-label={t('accounts.moveUp', {
                                label: account.label,
                              })}
                              disabled={index === 0 || reorder.isPending}
                              onClick={() => moveAccount(index, -1)}
                            >
                              <ArrowUp />
                            </Button>
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              data-ui="provider-account-move-down"
                              aria-label={t('accounts.moveDown', {
                                label: account.label,
                              })}
                              disabled={
                                index === sectionAccounts.length - 1 ||
                                reorder.isPending
                              }
                              onClick={() => moveAccount(index, 1)}
                            >
                              <ArrowDown />
                            </Button>
                          </div>
                          <span className="text-xs text-muted-foreground">
                            {accountStateText(t, account)}
                          </span>
                          {accountActions(account)}
                        </div>
                        {harnessNotice(account)}
                        {editingId === account.id && (
                          <AccountEditForm
                            account={account}
                            refresh={refresh}
                            onDone={() => setEditingId(null)}
                          />
                        )}
                        <UsageBars
                          usage={usageQuery.data?.usage[account.id]}
                          loading={usageQuery.isLoading}
                          capacity={account.capacity}
                          windowFilter={mistralWindowFilter(account.provider)}
                        />
                        {account.provider === 'openrouter' &&
                          account.scope === 'shared' &&
                          usageQuery.data?.credits && (
                            <CreditsRow
                              inline
                              credits={usageQuery.data.credits}
                              models={usageQuery.data.openRouterModels}
                            />
                          )}
                        {account.provider === 'anthropic-admin' &&
                          spendFor(account) && (
                            <ApiSpendRow inline spend={spendFor(account)!} />
                          )}
                        {account.provider === 'anthropic-api' &&
                          usageKey(account, adminFor(account))}
                      </div>
                    ))}
                    {section === 'inference' &&
                      usageQuery.data?.credits &&
                      !sharedOpenRouter && (
                        <CreditsRow
                          credits={usageQuery.data.credits}
                          models={usageQuery.data.openRouterModels}
                        />
                      )}
                    {section === 'inference' &&
                      usageQuery.data?.apiSpend &&
                      !sharedAdminAccount && (
                        <ApiSpendRow spend={usageQuery.data.apiSpend} />
                      )}
                    {section === 'inference' &&
                      usageQuery.data?.mistralBudget && (
                        <MistralBudgetRow
                          budget={usageQuery.data.mistralBudget}
                        />
                      )}
                  </CardContent>
                </Card>
              </TabsContent>
            </Tabs>
          )}
        </div>
      </div>
    </div>
  );
}

// Tells the admin that the provider's sign-in CLI is missing in the sandbox and
// how to install it. Follows the listing: a refetch reporting it installed
// removes the notice, no reload needed.
function HarnessMissingNotice({
  harness,
  refresh,
  className,
}: {
  harness: string;
  refresh: () => Promise<unknown>;
  className?: string;
}) {
  const { t } = useTranslation('admin-providers');
  const [copied, setCopied] = useState(false);
  const command = t('harnessMissing.command', { harness });
  return (
    <div
      data-ui="provider-harness-missing"
      data-harness={harness}
      className={cn(
        'space-y-2 rounded-md border border-destructive/50 bg-destructive/10 p-3',
        className,
      )}
    >
      <p className="text-sm">{t('harnessMissing.title', { harness })}</p>
      <div className="flex flex-wrap items-center gap-2">
        <code
          data-ui="provider-harness-command"
          className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 font-mono text-xs"
        >
          {command}
        </code>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-ui="provider-harness-copy"
          onClick={async () => {
            if (await copyToClipboard(command)) setCopied(true);
            else toast.error(t('harnessMissing.copyFailed'));
          }}
        >
          {copied ? (
            <Check className="mr-1 size-3.5" />
          ) : (
            <Copy className="mr-1 size-3.5" />
          )}
          {copied ? t('harnessMissing.copied') : t('harnessMissing.copy')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        <Trans
          t={t}
          i18nKey="harnessMissing.otherSetup"
          values={{ harness }}
          components={{ code: <code className="font-mono" /> }}
        />
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-ui="provider-harness-check-again"
        onClick={() => void refresh()}
      >
        {t('harnessMissing.checkAgain')}
      </Button>
    </div>
  );
}

function resetsIn(t: TFunction<'admin-providers'>, at?: number) {
  if (!at) return '';
  const minutes = Math.max(0, Math.round((at - Date.now()) / 60_000));
  if (minutes < 60) return t('usage.resetsInMinutes', { minutes });
  if (minutes < 2880)
    return t('usage.resetsInHours', {
      hours: Math.floor(minutes / 60),
      minutes: minutes % 60,
    });
  return t('usage.resetsInDays', { days: Math.round(minutes / 1440) });
}

// A Mistral account bills one allowance only: the Vibe key the Vibe Code
// window, the API key the API window. Billing reports both for either key.
function mistralWindowFilter(provider: string) {
  if (provider === 'mistral-vibe')
    return (label: string) => /vibe/i.test(label);
  if (provider === 'mistral-eu') return (label: string) => !/vibe/i.test(label);
  return undefined;
}

function remainingOf(capacity: number, usedPercent: number) {
  return Math.round((capacity * (100 - usedPercent)) / 100);
}

const MS_PER_DAY = 86_400_000;

function useUtcDayTimestamp(enabled: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const syncNow = () => {
      const next = Date.now();
      setNowMs((prev) =>
        Math.floor(prev / MS_PER_DAY) === Math.floor(next / MS_PER_DAY)
          ? prev
          : next,
      );
      return next;
    };
    const schedule = (now: number) => {
      clearTimeout(timer);
      const nextMidnight = (Math.floor(now / MS_PER_DAY) + 1) * MS_PER_DAY;
      const delay = Math.max(100, nextMidnight - now + 50);
      timer = setTimeout(() => {
        schedule(syncNow());
      }, delay);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') schedule(syncNow());
    };
    schedule(syncNow());
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [enabled]);
  return nowMs;
}

function parseUtcDate(
  value: string | undefined,
): { year: number; month: number; day: number; dateStr: string } | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day, dateStr: value };
}

function KeyStatusBadge({
  account,
  nowMs,
}: {
  account: ProviderAccountsView['accounts'][number];
  nowMs: number;
}) {
  const { t } = useTranslation('admin-providers');
  if (!keyProviders.has(account.provider)) return null;
  const parsed = parseUtcDate(account.expiresAt);
  const rejected = account.keyCheck === 'rejected';
  if (!rejected && !parsed) return null;

  const endOfDayMs = parsed
    ? Date.UTC(parsed.year, parsed.month - 1, parsed.day + 1)
    : 0;
  const remainingMs = parsed ? endOfDayMs - nowMs : 0;
  const isExpired = parsed !== null && remainingMs <= 0;
  const daysLeft =
    parsed && !isExpired ? Math.floor(remainingMs / MS_PER_DAY) : 0;

  let text: string;
  let tone: 'neutral' | 'warning' | 'destructive';
  let status: 'rejected' | 'expired' | 'expiring' | 'valid';
  if (rejected) {
    text = t('badge.keyRejected');
    tone = 'destructive';
    status = 'rejected';
  } else if (isExpired) {
    text = t('badge.expired');
    tone = 'destructive';
    status = 'expired';
  } else if (daysLeft === 0) {
    text = t('badge.expiresToday');
    tone = 'destructive';
    status = 'expiring';
  } else {
    text = t('badge.expiresIn', { count: daysLeft });
    tone =
      daysLeft <= 3 ? 'destructive' : daysLeft <= 14 ? 'warning' : 'neutral';
    status = daysLeft <= 14 ? 'expiring' : 'valid';
  }

  const tooltipParts: string[] = [];
  if (rejected) tooltipParts.push(t('badge.keyRejected'));
  if (parsed) {
    const sourceText =
      account.expirySource === 'provider'
        ? t('badge.sourceProvider')
        : account.expirySource === 'manual'
          ? t('badge.sourceManual')
          : null;
    const dateText = t(
      isExpired ? 'badge.tooltipExpired' : 'badge.tooltipExpires',
      {
        date: parsed.dateStr,
      },
    );
    tooltipParts.push(sourceText ? `${dateText} (${sourceText})` : dateText);
  }
  if (
    typeof account.keyCheckedAt === 'number' &&
    Number.isFinite(account.keyCheckedAt)
  ) {
    tooltipParts.push(
      t('badge.lastChecked', {
        when: new Date(account.keyCheckedAt).toLocaleString(uiLocale()),
      }),
    );
  }
  const tooltip = tooltipParts.join(' · ');

  const variant =
    tone === 'destructive'
      ? 'destructive'
      : tone === 'warning'
        ? 'outline'
        : 'secondary';
  const className =
    tone === 'warning'
      ? 'border-amber-500/50 bg-amber-500/10 text-amber-800 dark:text-amber-300'
      : undefined;

  return (
    <Tooltip content={tooltip} redundant={false}>
      <Badge
        variant={variant}
        data-ui="provider-account-key-status"
        data-account-id={account.id}
        data-status={status}
        data-tone={tone}
        className={className}
      >
        {text}
      </Badge>
    </Tooltip>
  );
}

function AccountEditForm({
  account,
  refresh,
  onDone,
}: {
  account: ProviderAccountsView['accounts'][number];
  refresh: () => Promise<unknown>;
  onDone: () => void;
}) {
  const { t } = useTranslation('admin-providers');
  // Tier and capacity compare inference accounts; code hosting has neither.
  const estimates = sectionOf(account.provider) === 'inference';
  const isKey = keyProviders.has(account.provider);
  const providerReportedExpiry = account.expirySource === 'provider';
  const initialExpiresAt =
    account.expirySource === 'manual' ? (account.expiresAt ?? '') : '';
  const [label, setLabel] = useState(account.label);
  const [tier, setTier] = useState(account.tier ?? '');
  const [capacity, setCapacity] = useState(
    account.capacity === undefined ? '' : String(account.capacity),
  );
  const [expiresAt, setExpiresAt] = useState(initialExpiresAt);
  const update = useMutation({
    mutationFn: (input: ProviderAccountPatch) =>
      updateProviderAccount(account.id, input),
    onSuccess: () => {
      void refresh();
      onDone();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: () => removeProviderAccount(account.id),
    onSuccess: () => {
      toast.success(t('edit.removed'));
      void refresh();
      onDone();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const trimmedLabel = label.trim();
  const trimmedTier = tier.trim();
  const capacityValue = capacity.trim() === '' ? null : Number(capacity);
  const valid =
    trimmedLabel.length >= 1 &&
    trimmedLabel.length <= 80 &&
    trimmedTier.length <= 40 &&
    (capacityValue === null ||
      (Number.isInteger(capacityValue) &&
        capacityValue >= 1 &&
        capacityValue <= 1000));
  const save = () => {
    // Send only the fields the admin changed; an empty tier, capacity, or expiry clears it.
    const input: ProviderAccountPatch = {};
    if (trimmedLabel !== account.label) input.label = trimmedLabel;
    if (trimmedTier !== (account.tier ?? ''))
      input.tier = trimmedTier === '' ? null : trimmedTier;
    if (capacityValue !== (account.capacity ?? null))
      input.capacity = capacityValue;
    if (isKey && !providerReportedExpiry && expiresAt !== initialExpiresAt)
      input.expiresAt = expiresAt === '' ? null : expiresAt;
    if (!Object.keys(input).length) return onDone();
    update.mutate(input);
  };
  return (
    <form
      data-ui="provider-account-edit"
      data-account-id={account.id}
      className="w-full space-y-3 rounded-md border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !update.isPending) save();
      }}
    >
      <div
        className={cn(
          'grid gap-3',
          estimates ? 'sm:grid-cols-3' : isKey && 'sm:grid-cols-2',
        )}
      >
        <div className="space-y-2">
          <Label htmlFor={'account-label-' + account.id}>
            {t('edit.label')}
          </Label>
          <Input
            id={'account-label-' + account.id}
            value={label}
            maxLength={80}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
        {estimates && (
          <>
            <div className="space-y-2">
              <Label htmlFor={'account-tier-' + account.id}>
                {t('edit.tier')}
              </Label>
              <Input
                id={'account-tier-' + account.id}
                value={tier}
                maxLength={40}
                placeholder={t('edit.tierPlaceholder')}
                onChange={(e) => setTier(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor={'account-capacity-' + account.id}>
                {t('edit.capacity')}
              </Label>
              <Input
                id={'account-capacity-' + account.id}
                type="number"
                min={1}
                max={1000}
                step={1}
                value={capacity}
                placeholder={t('edit.capacityPlaceholder')}
                onChange={(e) => setCapacity(e.target.value)}
              />
            </div>
          </>
        )}
        {isKey && (
          <div className="space-y-2">
            <Label htmlFor={'account-expires-at-' + account.id}>
              {t('connect.keyExpiresOn')}
            </Label>
            <Input
              id={'account-expires-at-' + account.id}
              type="date"
              disabled={providerReportedExpiry}
              aria-describedby={
                providerReportedExpiry
                  ? 'account-expires-hint-' + account.id
                  : undefined
              }
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
            {providerReportedExpiry && (
              <p
                id={'account-expires-hint-' + account.id}
                className="text-xs text-muted-foreground"
              >
                {t('edit.reportedByProvider')}
              </p>
            )}
          </div>
        )}
      </div>
      {estimates && (
        <p className="text-xs text-muted-foreground">
          {t('edit.capacityHint')}
        </p>
      )}
      {update.error && (
        <p
          role="alert"
          className="whitespace-pre-line text-sm text-destructive"
        >
          {update.error.message}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="destructive"
          className="mr-auto"
          data-ui="provider-account-remove"
          disabled={remove.isPending || update.isPending}
          onClick={async () => {
            const confirmed = await confirmAction(
              t('edit.removeConfirm.message'),
              {
                title: t('edit.removeConfirm.title', { label: account.label }),
                confirmLabel: t('edit.removeAccount'),
                cancelLabel: t('common:cancel'),
                closeLabel: t('common:close'),
                destructive: true,
              },
            );
            if (confirmed) remove.mutate();
          }}
        >
          {remove.isPending ? t('edit.removing') : t('edit.removeAccount')}
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          {t('common:cancel')}
        </Button>
        <Button type="submit" disabled={!valid || update.isPending}>
          {update.isPending ? t('edit.saving') : t('common:save')}
        </Button>
      </div>
    </form>
  );
}

const dollars = (amount: number) => `$${amount.toFixed(2)}`;
// Cheap models cost cents or less per million tokens, so keep enough digits to tell them apart.
const tokenPrice = (amount: number) =>
  `$${amount < 0.1 ? amount.toPrecision(2) : amount.toFixed(2)}`;

// OpenRouter is prepaid credits, not a sign-in: there is no reset, so the bar
// shows how much of the purchased balance is spent.
function CreditsRow({
  credits,
  models,
  inline,
}: {
  credits: ProviderCredits;
  models?: OpenRouterModelPrice[];
  /** Shown inside the OpenRouter account's own row, which already names it. */
  inline?: boolean;
}) {
  const { t } = useTranslation('admin-providers');
  const usedPercent =
    credits.totalCredits > 0
      ? Math.min(
          100,
          Math.max(0, (credits.totalUsage / credits.totalCredits) * 100),
        )
      : 100;
  return (
    <div
      data-ui="provider-credits"
      data-provider={credits.provider}
      className={
        'flex flex-wrap items-center justify-between gap-2' +
        (inline ? ' w-full' : ' border-t pt-3')
      }
    >
      {inline ? (
        <span className="text-xs text-muted-foreground">
          {t('credits.prepaid')}
        </span>
      ) : (
        <div className="flex min-w-0 items-center gap-3">
          <Coins aria-hidden="true" className="size-6 shrink-0" />
          <div className="min-w-0">
            <p className="break-words text-sm font-medium">OpenRouter</p>
            <p className="break-words text-xs text-muted-foreground">
              {t('credits.prepaidFile')}
            </p>
          </div>
        </div>
      )}
      <span className="text-sm font-medium">
        {t('credits.left', { amount: dollars(credits.remaining) })}
      </span>
      <div className="w-full space-y-1">
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>
            {t('credits.usedOf', {
              used: dollars(credits.totalUsage),
              total: dollars(credits.totalCredits),
            })}
          </span>
          <span>{t('credits.noReset')}</span>
        </div>
        <div
          role="progressbar"
          aria-label={t('credits.barLabel')}
          aria-valuenow={Math.round(usedPercent)}
          aria-valuemin={0}
          aria-valuemax={100}
          className="h-1.5 overflow-hidden rounded bg-muted"
        >
          <div
            className={
              'h-full ' +
              (usedPercent >= 90
                ? 'bg-destructive'
                : usedPercent >= 70
                  ? 'bg-yellow-600 dark:bg-yellow-500'
                  : 'bg-primary')
            }
            style={{ width: `${usedPercent}%` }}
          />
        </div>
      </div>
      {!!models?.length && (
        <details data-ui="provider-model-prices" className="w-full text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {t('credits.modelPrices', { number: models.length })}
          </summary>
          <ul className="mt-2 space-y-1">
            {models.map((m) => (
              <li
                key={m.model}
                data-model={m.model}
                className="flex flex-wrap justify-between gap-x-3"
              >
                <span className="min-w-0 break-words">{m.name}</span>
                <span className="text-muted-foreground">
                  {m.inputPerMillion === 0 && m.outputPerMillion === 0
                    ? t('credits.free')
                    : t('credits.price', {
                        input: tokenPrice(m.inputPerMillion),
                        output: tokenPrice(m.outputPerMillion),
                      })}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

// Anthropic API credits: the cost report gives spend only, never the balance.
function ApiSpendRow({
  spend,
  inline,
}: {
  spend: ProviderApiSpend;
  /** Shown inside the Anthropic Admin account's row: its key reads the spend. */
  inline?: boolean;
}) {
  const { t } = useTranslation('admin-providers');
  const models = Object.entries(spend.models).sort(([, a], [, b]) => b - a);
  const since = new Date(spend.periodStart).toLocaleDateString(uiLocale(), {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  return (
    <div
      data-ui="provider-api-spend"
      data-provider={spend.provider}
      className={
        'flex flex-wrap items-center justify-between gap-2' +
        (inline ? ' w-full' : ' border-t pt-3')
      }
    >
      {inline ? (
        <span className="text-xs text-muted-foreground">
          {t('spend.inline')}
        </span>
      ) : (
        <div className="flex min-w-0 items-center gap-3">
          <Coins aria-hidden="true" className="size-6 shrink-0" />
          <div className="min-w-0">
            <p className="break-words text-sm font-medium">Anthropic API</p>
            <p className="break-words text-xs text-muted-foreground">
              {t('spend.credits')}
            </p>
          </div>
        </div>
      )}
      <span className="text-sm font-medium">
        {t('spend.spent', { amount: dollars(spend.spent) })}
      </span>
      <p className="w-full text-xs text-muted-foreground">
        {t('spend.since', { date: since })}
      </p>
      {!!models.length && (
        <details data-ui="provider-api-spend-models" className="w-full text-xs">
          <summary className="cursor-pointer text-muted-foreground">
            {t('spend.byModel', { number: models.length })}
          </summary>
          <ul className="mt-2 space-y-1">
            {models.map(([model, amount]) => (
              <li
                key={model}
                data-model={model}
                className="flex flex-wrap justify-between gap-x-3"
              >
                <span className="min-w-0 break-words">{model}</span>
                <span className="text-muted-foreground">{dollars(amount)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

// Mistral's API and Vibe Code allowances, read by Box from Mistral billing.
function MistralBudgetRow({ budget }: { budget: ProviderAccountUsage }) {
  const { t } = useTranslation('admin-providers');
  return (
    <div
      data-ui="provider-mistral-budget"
      className="flex flex-wrap items-center justify-between gap-2 border-t pt-3"
    >
      <div className="flex min-w-0 items-center gap-3">
        <RuntimeHarnessIcon
          icon="/harness-icons/mistral.svg"
          className="size-6 shrink-0"
        />
        <div className="min-w-0">
          <p className="break-words text-sm font-medium">
            {t('mistral.title')}
          </p>
          <p className="break-words text-xs text-muted-foreground">
            {t('mistral.subtitle')}
          </p>
        </div>
      </div>
      <UsageBars usage={budget} loading={false} />
    </div>
  );
}

function UsageBars({
  usage,
  loading,
  capacity,
  windowFilter,
}: {
  usage?: ProviderAccountUsage;
  loading: boolean;
  capacity?: number;
  windowFilter?: (label: string) => boolean;
}) {
  const { t } = useTranslation('admin-providers');
  if (!usage)
    return loading ? (
      <p className="w-full text-xs text-muted-foreground">
        {t('usage.loading')}
      </p>
    ) : null;
  if ('error' in usage)
    return (
      <p className="w-full text-xs text-muted-foreground">
        {t('usage.unavailable', { error: usage.error })}
      </p>
    );
  return (
    <div className="w-full space-y-2" data-ui="provider-usage">
      {usage.resets && (
        <p
          className="text-xs text-muted-foreground"
          data-ui="provider-usage-resets"
        >
          {t('usage.limitResets', { count: usage.resets.available })}
          {usage.resets.expiresAt
            ? ` · ${t('usage.resetExpires', {
                count: usage.resets.available,
                date: new Date(usage.resets.expiresAt).toLocaleDateString(
                  uiLocale(),
                ),
              })}`
            : ''}
        </p>
      )}
      {(windowFilter
        ? usage.windows.filter((w) => windowFilter(w.label))
        : usage.windows
      ).map((w) => (
        <div key={w.label} className="space-y-1">
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>
              {t('usage.used', {
                label: w.label,
                percent: Math.round(w.usedPercent),
              })}
              {capacity !== undefined && (
                <>
                  {' '}
                  ·{' '}
                  {t('usage.capacityLeft', {
                    remaining: remainingOf(capacity, w.usedPercent),
                    capacity,
                  })}
                </>
              )}
            </span>
            <span>{resetsIn(t, w.resetsAt)}</span>
          </div>
          <div
            role="progressbar"
            aria-label={t('usage.barLabel', { label: w.label })}
            aria-valuenow={Math.round(w.usedPercent)}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-1.5 overflow-hidden rounded bg-muted"
          >
            <div
              className={
                'h-full ' +
                (w.usedPercent >= 90
                  ? 'bg-destructive'
                  : w.usedPercent >= 70
                    ? 'bg-yellow-600 dark:bg-yellow-500'
                    : 'bg-primary')
              }
              style={{ width: `${w.usedPercent}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function LoginCard({
  login,
  refresh,
  focused,
}: {
  login: ProviderAccountsView['logins'][number];
  refresh: () => Promise<unknown>;
  focused: boolean;
}) {
  const { t } = useTranslation('admin-providers');
  const [value, setValue] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused)
      ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focused]);
  const expires = new Date(login.expiresAt).toLocaleTimeString(uiLocale(), {
    hour: '2-digit',
    minute: '2-digit',
  });
  const complete = useMutation({
    mutationFn: () => completeProviderLogin(login.id, value.trim()),
    onSuccess: () => {
      setValue('');
      void refresh();
    },
    onError: () => {
      setValue('');
      toast.error(t('login.rejected'));
    },
  });
  const cancel = useMutation({
    mutationFn: () => cancelProviderLogin(login.id),
    onSuccess: refresh,
    onError: () => toast.error(t('login.cancelFailed')),
  });
  return (
    <Card
      ref={ref}
      data-ui="provider-login"
      data-login-id={login.id}
      className={focused ? 'border-primary' : undefined}
    >
      <CardContent className="space-y-3 p-4">
        <CardTitle className="break-words text-base">
          {t('login.title', {
            provider: providerName(t, login.provider) || login.provider,
            label: login.label,
          })}
        </CardTitle>
        <p role="status" className="text-sm text-muted-foreground">
          {stateText(t, login.state) || login.state}
        </p>
        {login.state === 'waiting' && (
          <>
            <ol
              data-ui="provider-login-steps"
              className="list-decimal space-y-1 pl-5 text-sm"
            >
              {login.authorizationUrl && (
                <li>
                  <Trans
                    t={t}
                    i18nKey="login.stepOpen"
                    components={{ strong: <strong /> }}
                  />
                </li>
              )}
              <li>{t('login.stepApprove')}</li>
              {login.userCode && <li>{t('login.stepUserCode')}</li>}
              {login.input === 'code' && (
                <li>
                  <Trans
                    t={t}
                    i18nKey="login.stepCode"
                    components={{ strong: <strong /> }}
                  />
                </li>
              )}
              {login.input === 'callback' && (
                <li>
                  <Trans
                    t={t}
                    i18nKey="login.stepCallback"
                    components={{
                      strong: <strong />,
                      code: <code className="font-mono" />,
                    }}
                  />
                </li>
              )}
              {login.input === 'none' && <li>{t('login.stepNone')}</li>}
            </ol>
            <p className="text-xs text-muted-foreground">
              {t('login.expiresAt', { time: expires })}
            </p>
            {login.authorizationUrl && (
              <Button asChild variant="outline">
                <a
                  href={login.authorizationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('login.openSignIn')}
                </a>
              </Button>
            )}
            {login.userCode && (
              <p className="text-sm">
                {t('login.verificationCode')}{' '}
                <code className="font-mono">{login.userCode}</code>
              </p>
            )}
            {login.input !== 'none' && (
              <div className="space-y-2">
                <Label htmlFor={'response-' + login.id}>
                  {login.input === 'callback'
                    ? t('login.callbackLabel')
                    : t('login.codeLabel')}
                </Label>
                <Input
                  id={'response-' + login.id}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
                <Button
                  disabled={!value.trim() || complete.isPending}
                  onClick={() => complete.mutate()}
                >
                  {t('login.complete')}
                </Button>
              </div>
            )}
          </>
        )}
        <Button
          variant="ghost"
          disabled={cancel.isPending}
          onClick={() => cancel.mutate()}
        >
          {t('login.cancel')}
        </Button>
      </CardContent>
    </Card>
  );
}

export const Route = createFileRoute('/admin/provider-accounts')({
  component: ProviderAccountsPage,
});
