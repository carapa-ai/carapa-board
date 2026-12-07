import { useEffect, useRef, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import {
  cancelMcpLogin,
  completeMcpLogin,
  deleteMcpService,
  fetchMcpConnections,
  fetchProjects,
  revokeMcpConnection,
  saveMcpService,
  startMcpLogin,
  type McpConnectionsView,
  type McpServiceInput,
} from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectItem } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { PageHeader } from '@/components/layout/page-header';
import { projectTreeOptions } from '@/components/layout/project-picker';
import { ProjectTreeMultiSelect } from '@/components/layout/project-tree-multi-select';
import { toast } from 'sonner';
import { pollUnlessError } from '@/lib/use-query-load-state';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import type { Project } from '@/types';

type Service = McpConnectionsView['services'][number];
type Login = McpConnectionsView['logins'][number];
type Target = { service: string; project: string };
type ServiceDialogState =
  | { mode: 'add' }
  | { mode: 'edit'; service: Service }
  | null;

const stateVariants = {
  connected: 'default',
  loginRequired: 'outline',
  refreshFailed: 'destructive',
} as const;

const stateLabelKeys = new Set(Object.keys(stateVariants));

const isPending = (login: Login) =>
  login.state === 'starting' || login.state === 'awaitingCallback';

export function McpConnectionsPage() {
  const { t } = useTranslation('admin');
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const queryClient = useQueryClient();
  const [revoking, setRevoking] = useState<Target | null>(null);
  const [serviceDialog, setServiceDialog] = useState<ServiceDialogState>(null);
  const [removingService, setRemovingService] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const query = useQuery({
    queryKey: queryKeys.admin.mcpConnections,
    queryFn: fetchMcpConnections,
    enabled: isAdmin,
    refetchInterval: pollUnlessError(2000),
    gcTime: 0,
  });
  const projectsQuery = useQuery({
    queryKey: queryKeys.projects.all,
    queryFn: fetchProjects,
    enabled: isAdmin,
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.mcpConnections });
  const start = useMutation({
    mutationFn: (target: Target) => startMcpLogin(target),
    onSuccess: refresh,
    onError: () => toast.error(t('mcp.toast.startFailed')),
  });
  const revoke = useMutation({
    mutationFn: (target: Target) => revokeMcpConnection(target),
    onSuccess: () => {
      setRevoking(null);
      toast.success(t('mcp.toast.revoked'));
      void refresh();
    },
    onError: () => toast.error(t('mcp.toast.revokeFailed')),
  });
  const removeService = useMutation({
    mutationFn: (name: string) => deleteMcpService(name),
    onSuccess: () => {
      setRemovingService(null);
      setRemoveError(null);
      toast.success(t('mcp.toast.serviceRemoved'));
      void refresh();
    },
    onError: (err: Error) => setRemoveError(err.message),
  });
  if (!isAdmin) return <div className="p-6">{t('adminRequired')}</div>;

  const logins = query.data?.logins ?? [];
  const visibleLogins = logins.filter((login) => login.state !== 'connected');
  const busy = (target: Target) =>
    start.isPending ||
    logins.some(
      (login) =>
        isPending(login) &&
        login.service === target.service &&
        login.project === target.project,
    );

  return (
    <div
      className="flex min-w-0 flex-1 flex-col overflow-hidden"
      id="mcp-connections"
    >
      <PageHeader title={t('mcp.title')} subtitle={t('mcp.subtitle')}>
        <Button size="sm" onClick={() => setServiceDialog({ mode: 'add' })}>
          {t('mcp.addService')}
        </Button>
      </PageHeader>
      <div className="flex-1 overflow-auto p-4 sm:p-6">
        <div className="mx-auto max-w-3xl space-y-4">
          <p className="text-sm text-muted-foreground">{t('mcp.intro')}</p>
          {query.isLoading && <p role="status">{t('mcp.loading')}</p>}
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
          {query.data && !query.data.services.length && (
            <p className="text-sm text-muted-foreground">
              {t('mcp.noServices')}
            </p>
          )}
          {query.data?.services.map((service) => (
            <ServiceCard
              key={service.service}
              service={service}
              busy={busy}
              onConnect={(project) =>
                start.mutate({ service: service.service, project })
              }
              onRevoke={(project) =>
                setRevoking({ service: service.service, project })
              }
              onEdit={() => setServiceDialog({ mode: 'edit', service })}
              onRemove={() => {
                setRemoveError(null);
                setRemovingService(service.service);
              }}
            />
          ))}
          {visibleLogins.map((login) => (
            <LoginCard
              key={login.id}
              login={login}
              tokenLogin={
                query.data?.services.find((s) => s.service === login.service)
                  ?.login === 'token'
              }
              refresh={refresh}
            />
          ))}
        </div>
      </div>
      {serviceDialog && (
        <ServiceDialog
          key={
            serviceDialog.mode === 'edit'
              ? `edit:${serviceDialog.service.service}`
              : 'add'
          }
          mode={serviceDialog.mode}
          initialService={
            serviceDialog.mode === 'edit' ? serviceDialog.service : undefined
          }
          existingServices={query.data?.services}
          servicesUpdatedAt={query.dataUpdatedAt}
          servicesError={query.error?.message ?? null}
          projects={projectsQuery.data ?? []}
          onEditExisting={(service) =>
            setServiceDialog({ mode: 'edit', service })
          }
          onClose={() => setServiceDialog(null)}
          onSaved={() => {
            setServiceDialog(null);
            toast.success(t('mcp.toast.serviceSaved'));
            void refresh();
          }}
        />
      )}
      <Dialog
        open={!!revoking}
        onOpenChange={(open) => {
          if (!open && !revoke.isPending) setRevoking(null);
        }}
      >
        <DialogContent data-ui="mcp-revoke-dialog">
          <DialogHeader>
            <DialogTitle>{t('mcp.revokeDialog.title')}</DialogTitle>
            <DialogDescription>
              {t('mcp.revokeDialog.description', {
                project: revoking?.project,
                service: revoking?.service,
              })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={revoke.isPending}
              onClick={() => setRevoking(null)}
            >
              {t('mcp.revokeDialog.keep')}
            </Button>
            <Button
              variant="destructive"
              disabled={revoke.isPending}
              onClick={() => revoking && revoke.mutate(revoking)}
            >
              {revoke.isPending
                ? t('mcp.revokeDialog.revoking')
                : t('mcp.revokeDialog.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!removingService}
        onOpenChange={(open) => {
          if (!open && !removeService.isPending) {
            setRemovingService(null);
            setRemoveError(null);
          }
        }}
      >
        <DialogContent data-ui="mcp-remove-service-dialog">
          <DialogHeader>
            <DialogTitle>{t('mcp.removeDialog.title')}</DialogTitle>
            <DialogDescription>
              {t('mcp.removeDialog.description', {
                service: removingService,
              })}
            </DialogDescription>
          </DialogHeader>
          {removeError && (
            <p role="alert" className="text-sm text-destructive">
              {removeError}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={removeService.isPending}
              onClick={() => {
                setRemovingService(null);
                setRemoveError(null);
              }}
            >
              {t('common:cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={removeService.isPending}
              onClick={() =>
                removingService && removeService.mutate(removingService)
              }
            >
              {removeService.isPending
                ? t('mcp.removeDialog.removing')
                : t('mcp.removeDialog.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ServiceDialog({
  mode,
  initialService,
  existingServices,
  servicesUpdatedAt,
  servicesError,
  projects,
  onEditExisting,
  onClose,
  onSaved,
}: {
  mode: 'add' | 'edit';
  initialService?: Service;
  existingServices?: Service[];
  /** `dataUpdatedAt` of the connections query: advances on every successful fetch. */
  servicesUpdatedAt: number;
  servicesError: string | null;
  projects: Project[];
  onEditExisting: (service: Service) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation('admin');
  const queryClient = useQueryClient();
  const isEdit = mode === 'edit';
  const [name, setName] = useState(initialService?.service ?? '');
  const [url, setUrl] = useState(
    initialService?.url ??
      (initialService?.host ? `https://${initialService.host}` : ''),
  );
  const [selectedProjects, setSelectedProjects] = useState<string[]>(() =>
    (initialService?.projects ?? []).map((p) => p.project),
  );
  const [authHosts, setAuthHosts] = useState(
    (initialService?.authHosts ?? []).join('\n'),
  );
  const [clientId, setClientId] = useState(initialService?.clientId ?? '');
  const [scopes, setScopes] = useState(
    (initialService?.scopes ?? []).join(' '),
  );
  const initialLoginMethod = initialService?.login ?? 'oauth';
  const [loginMethod, setLoginMethod] = useState<'oauth' | 'token'>(
    initialLoginMethod,
  );
  const [mediateElicitation, setMediateElicitation] = useState(
    initialService?.mediateElicitation ?? false,
  );
  const [advancedOpen, setAdvancedOpen] = useState(
    Boolean(
      initialService?.authHosts?.length ||
      initialService?.clientId ||
      initialService?.mediateElicitation ||
      initialService?.scopes?.length,
    ),
  );
  const [error, setError] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [rejectedName, setRejectedName] = useState<string | null>(null);
  // Version of the service list at the moment the 412 was recorded. Only a
  // fetch that lands AFTER the rejection (a dataUpdatedAt beyond this stamp)
  // may clear the clash; the pre-check list current at the rejection predates
  // it and proves nothing about the name.
  const rejectedStampRef = useRef(0);

  const retryCheck = useMutation({
    mutationFn: () => fetchMcpConnections(),
    onSuccess: (latest) => {
      setCheckError(null);
      queryClient.setQueryData(queryKeys.admin.mcpConnections, latest);
    },
    onError: (err: Error) => setCheckError(err.message),
  });

  const save = useMutation({
    mutationFn: async ({
      serviceName,
      input,
    }: {
      serviceName: string;
      input: McpServiceInput;
    }): Promise<{ blocked: boolean }> => {
      let latest: McpConnectionsView;
      try {
        latest = await fetchMcpConnections();
      } catch (err) {
        setCheckError(err instanceof Error ? err.message : String(err));
        return { blocked: true };
      }
      setCheckError(null);
      queryClient.setQueryData(queryKeys.admin.mcpConnections, latest);
      if (isEdit) {
        if (!latest.services.some((s) => s.service === initialService?.service))
          return { blocked: true };
      } else if (latest.services.some((s) => s.service === serviceName)) {
        return { blocked: true };
      }
      try {
        await saveMcpService(serviceName, input, { createOnly: !isEdit });
      } catch (err) {
        if (isEdit || (err as { status?: number }).status !== 412) throw err;
        // Another admin created this name since the pre-check: show the name clash,
        // even when the list refresh below fails.
        setRejectedName(serviceName);
        rejectedStampRef.current =
          queryClient.getQueryState(queryKeys.admin.mcpConnections)
            ?.dataUpdatedAt ?? 0;
        try {
          queryClient.setQueryData(
            queryKeys.admin.mcpConnections,
            await fetchMcpConnections(),
          );
        } catch (refreshErr) {
          setCheckError(
            refreshErr instanceof Error
              ? refreshErr.message
              : String(refreshErr),
          );
        }
        return { blocked: true };
      }
      return { blocked: false };
    },
    onSuccess: (result) => {
      if (!result.blocked) onSaved();
    },
    onError: (err: Error) => setError(err.message),
  });

  // Keep projects already assigned to the service listed even when they are
  // not in the visible project list, so unchecking one can be undone in place.
  const projectOptions = (() => {
    const byId = new Map(projects.map((project) => [project.id, project]));
    for (const { project } of initialService?.projects ?? []) {
      if (!byId.has(project)) {
        byId.set(project, { id: project, folder: project, name: project });
      }
    }
    return projectTreeOptions([...byId.values()]);
  })();

  const toggleProject = (projectId: string, checked: boolean) => {
    setSelectedProjects((prev) =>
      checked
        ? prev.includes(projectId)
          ? prev
          : [...prev, projectId]
        : prev.filter((id) => id !== projectId),
    );
  };

  const trimmedName = name.trim();
  const trimmedUrl = url.trim();
  const activeCheckError = checkError ?? servicesError;
  const checkingServices = existingServices === undefined && !activeCheckError;
  const servicesUnavailable =
    existingServices === undefined || Boolean(activeCheckError);
  const collidingService =
    !isEdit && trimmedName
      ? existingServices?.find((s) => s.service === trimmedName)
      : undefined;
  const rejectedClash =
    !isEdit && rejectedName !== null && trimmedName === rejectedName;
  const removedWhileEditing =
    isEdit &&
    existingServices !== undefined &&
    !existingServices.some((s) => s.service === initialService?.service);
  // A successful refresh that lands after the 412 and no longer lists the
  // rejected name clears the clash (the service was deleted elsewhere) along
  // with the stale verification error of the failed post-412 refresh, so Save
  // is re-enabled for that name. A failed refresh — or the pre-check list that
  // was current at the rejection — keeps the clash: while the list is
  // unverifiable the stale `rejectedName` is the only proof the name was taken.
  // `servicesError` (the query's own refresh) is the gate here, not the
  // dialog-local `checkError`: a newer successful poll supersedes it.
  useEffect(() => {
    if (
      rejectedName !== null &&
      existingServices !== undefined &&
      servicesUpdatedAt > rejectedStampRef.current &&
      !servicesError &&
      !existingServices.some((s) => s.service === rejectedName)
    ) {
      setRejectedName(null);
      setCheckError(null);
    }
  }, [existingServices, servicesUpdatedAt, servicesError, rejectedName]);
  const canSubmit =
    !save.isPending &&
    !retryCheck.isPending &&
    !servicesUnavailable &&
    !collidingService &&
    !rejectedClash &&
    !removedWhileEditing &&
    trimmedName.length > 0 &&
    trimmedUrl.length > 0 &&
    selectedProjects.length > 0;

  const submit = () => {
    if (!canSubmit) return;
    setError(null);
    const input: McpServiceInput = {
      url: trimmedUrl,
      projects: selectedProjects,
      mediateElicitation,
    };
    if (loginMethod === 'token') {
      // Box refuses OAuth fields on a token service.
      input.login = 'token';
      save.mutate({ serviceName: trimmedName, input });
      return;
    }
    if (isEdit && initialLoginMethod === 'token') input.login = 'oauth';
    const parsedAuthHosts = authHosts
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parsedAuthHosts.length > 0) input.authHosts = parsedAuthHosts;
    const trimmedClientId = clientId.trim();
    if (trimmedClientId) input.clientId = trimmedClientId;
    const parsedScopes = scopes.split(/\s+/).filter(Boolean);
    if (parsedScopes.length > 0) input.scopes = parsedScopes;
    save.mutate({ serviceName: trimmedName, input });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent
        data-ui="mcp-service-dialog"
        className="max-h-[90vh] overflow-y-auto sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>
            {isEdit
              ? t('mcp.serviceDialog.editTitle')
              : t('mcp.serviceDialog.addTitle')}
          </DialogTitle>
          <DialogDescription>
            {t('mcp.serviceDialog.description')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="mcp-service-name" className="text-sm font-medium">
              {t('mcp.serviceDialog.name')}
            </label>
            <Input
              id="mcp-service-name"
              className="font-mono"
              placeholder={t('mcp.serviceDialog.namePlaceholder')}
              value={name}
              readOnly={isEdit}
              disabled={isEdit}
              aria-invalid={
                Boolean(collidingService) || rejectedClash || undefined
              }
              onChange={(e) => setName(e.target.value)}
            />
            {collidingService || rejectedClash ? (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-2 text-xs text-destructive"
              >
                <span>
                  {collidingService
                    ? collidingService.source === 'admin'
                      ? t('mcp.serviceDialog.nameExistsAdmin', {
                          name: collidingService.service,
                        })
                      : t('mcp.serviceDialog.nameExistsOperator', {
                          name: collidingService.service,
                        })
                    : t('mcp.serviceDialog.nameExistsAdmin', {
                        name: trimmedName,
                      })}
                </span>
                {collidingService?.source === 'admin' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onEditExisting(collidingService)}
                  >
                    {t('mcp.serviceDialog.editExisting', {
                      name: collidingService.service,
                    })}
                  </Button>
                )}
              </div>
            ) : (
              !isEdit && (
                <p className="text-xs text-muted-foreground">
                  {t('mcp.serviceDialog.nameHint')}
                </p>
              )
            )}
          </div>
          <div className="space-y-1.5">
            <label htmlFor="mcp-service-url" className="text-sm font-medium">
              {t('mcp.serviceDialog.url')}
            </label>
            <Input
              id="mcp-service-url"
              placeholder={t('mcp.serviceDialog.urlPlaceholder')}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium">
              {t('mcp.serviceDialog.projects')}
            </p>
            {projectOptions.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t('mcp.serviceDialog.noBoardProjects')}
              </p>
            ) : (
              <ProjectTreeMultiSelect
                options={projectOptions}
                selectedIds={selectedProjects}
                onToggle={(project, checked) =>
                  toggleProject(project.id, checked)
                }
                emptyLabel={t('mcp.serviceDialog.projectsEmpty')}
                dataUi={{
                  trigger: 'mcp-service-projects-trigger',
                  content: 'mcp-service-project-tree',
                  item: 'mcp-service-project',
                }}
              />
            )}
            <p className="text-xs text-muted-foreground">
              {t('mcp.serviceDialog.projectsHint')}
            </p>
          </div>
          <div className="space-y-1.5" data-ui="mcp-service-login-method">
            <p className="text-sm font-medium">
              {t('mcp.serviceDialog.loginMethod')}
            </p>
            <Select
              aria-label={t('mcp.serviceDialog.loginMethod')}
              value={loginMethod}
              onValueChange={(next) =>
                setLoginMethod(next === 'token' ? 'token' : 'oauth')
              }
            >
              <SelectItem value="oauth">
                {t('mcp.serviceDialog.loginMethodOauth')}
              </SelectItem>
              <SelectItem value="token">
                {t('mcp.serviceDialog.loginMethodToken')}
              </SelectItem>
            </Select>
            {loginMethod === 'token' && (
              <p className="text-xs text-muted-foreground">
                {t('mcp.serviceDialog.loginMethodTokenHint')}
              </p>
            )}
            {isEdit && loginMethod !== initialLoginMethod && (
              <p role="status" className="text-xs text-destructive">
                {t('mcp.serviceDialog.loginMethodChanged')}
              </p>
            )}
          </div>
          <div className="space-y-3 border-t border-border pt-3">
            <button
              type="button"
              aria-expanded={advancedOpen}
              className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-xs"
              onClick={() => setAdvancedOpen((v) => !v)}
            >
              <ChevronRight
                className={cn(
                  'size-4 transition-transform',
                  advancedOpen && 'rotate-90',
                )}
              />
              {t('mcp.serviceDialog.advanced')}
            </button>
            {advancedOpen && (
              <div data-ui="mcp-service-advanced" className="space-y-3 pl-1">
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox
                      checked={mediateElicitation}
                      onCheckedChange={(value) =>
                        setMediateElicitation(value === true)
                      }
                    />
                    {t('mcp.serviceDialog.mediateElicitation')}
                  </label>
                  <p className="text-xs text-muted-foreground">
                    {t('mcp.serviceDialog.mediateElicitationHint')}
                  </p>
                </div>
                {loginMethod === 'oauth' && (
                  <>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="mcp-service-auth-hosts"
                        className="text-sm font-medium"
                      >
                        {t('mcp.serviceDialog.authHosts')}
                      </label>
                      <Textarea
                        id="mcp-service-auth-hosts"
                        className="font-mono"
                        rows={2}
                        placeholder={t(
                          'mcp.serviceDialog.authHostsPlaceholder',
                        )}
                        value={authHosts}
                        onChange={(e) => setAuthHosts(e.target.value)}
                      />
                      <p className="text-xs text-muted-foreground">
                        {t('mcp.serviceDialog.authHostsHint')}
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="mcp-service-client-id"
                        className="text-sm font-medium"
                      >
                        {t('mcp.serviceDialog.clientId')}
                      </label>
                      <Input
                        id="mcp-service-client-id"
                        className="font-mono"
                        placeholder={t('mcp.serviceDialog.clientIdPlaceholder')}
                        value={clientId}
                        onChange={(e) => setClientId(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="mcp-service-scopes"
                        className="text-sm font-medium"
                      >
                        {t('mcp.serviceDialog.scopes')}
                      </label>
                      <Input
                        id="mcp-service-scopes"
                        className="font-mono"
                        placeholder={t('mcp.serviceDialog.scopesPlaceholder')}
                        value={scopes}
                        onChange={(e) => setScopes(e.target.value)}
                      />
                      <p className="text-xs text-muted-foreground">
                        {t('mcp.serviceDialog.scopesHint')}
                      </p>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
          {checkingServices && (
            <p role="status" className="text-sm text-muted-foreground">
              {t('mcp.serviceDialog.checkingServices')}
            </p>
          )}
          {activeCheckError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive"
            >
              <span>
                {t('mcp.serviceDialog.servicesCheckFailed')} ({activeCheckError}
                )
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={retryCheck.isPending}
                onClick={() => retryCheck.mutate()}
              >
                {t('common:retry')}
              </Button>
            </div>
          )}
          {removedWhileEditing && (
            <p role="alert" className="text-sm text-destructive">
              {t('mcp.serviceDialog.removedWhileEditing')}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={save.isPending} onClick={onClose}>
            {t('common:cancel')}
          </Button>
          <Button disabled={!canSubmit} onClick={submit}>
            {save.isPending ? t('mcp.serviceDialog.saving') : t('common:save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ServiceCard({
  service,
  busy,
  onConnect,
  onRevoke,
  onEdit,
  onRemove,
}: {
  service: Service;
  busy: (target: Target) => boolean;
  onConnect: (project: string) => void;
  onRevoke: (project: string) => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('admin');
  return (
    <Card data-ui="mcp-service" data-service={service.service}>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="break-words text-base">
              {service.service}
            </CardTitle>
            <p className="break-words text-xs text-muted-foreground">
              {service.url ?? service.host}
            </p>
          </div>
          {service.source === 'admin' && (
            <div className="flex shrink-0 items-center gap-2">
              <Button size="sm" variant="outline" onClick={onEdit}>
                {t('common:edit')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={onRemove}
              >
                {t('mcp.removeService')}
              </Button>
            </div>
          )}
          {service.source === 'operator' && (
            <span
              data-ui="mcp-service-source"
              className="shrink-0 text-xs text-muted-foreground"
            >
              {t('mcp.hostConfigured')}
            </span>
          )}
        </div>
        {service.login === 'token' && (
          <Badge variant="outline" data-ui="mcp-service-token-login">
            {t('mcp.tokenLogin')}
          </Badge>
        )}
        {service.source === 'operator' && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={service.mediateElicitation ?? false} disabled />
            {t('mcp.serviceDialog.mediateElicitation')}
          </label>
        )}
        {!service.projects.length ? (
          <p className="text-sm text-muted-foreground">{t('mcp.noProjects')}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 pr-2 font-normal">
                  {t('mcp.columns.project')}
                </th>
                <th className="py-1 pr-2 font-normal">
                  {t('mcp.columns.state')}
                </th>
                <th className="py-1 text-right font-normal">
                  {t('mcp.columns.actions')}
                </th>
              </tr>
            </thead>
            <tbody>
              {service.projects.map((row) => (
                <tr
                  key={row.project}
                  data-ui="mcp-connection"
                  data-service={service.service}
                  data-project={row.project}
                  className="border-t"
                >
                  <td className="break-words py-2 pr-2 font-medium">
                    {row.project}
                  </td>
                  <td className="py-2 pr-2">
                    <Badge variant={stateVariants[row.state] ?? 'outline'}>
                      {stateLabelKeys.has(row.state)
                        ? t(`mcp.state.${row.state}`)
                        : row.state}
                    </Badge>
                  </td>
                  <td className="py-2">
                    <div className="flex flex-wrap justify-end gap-2">
                      {row.state !== 'connected' && (
                        <Button
                          size="sm"
                          disabled={busy({
                            service: service.service,
                            project: row.project,
                          })}
                          onClick={() => onConnect(row.project)}
                        >
                          {t('mcp.connect')}
                        </Button>
                      )}
                      {row.state !== 'loginRequired' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => onRevoke(row.project)}
                        >
                          {t('mcp.revoke')}
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

function LoginCard({
  login,
  tokenLogin,
  refresh,
}: {
  login: Login;
  tokenLogin: boolean;
  refresh: () => Promise<unknown>;
}) {
  const { t } = useTranslation('admin');
  const [value, setValue] = useState('');
  const complete = useMutation({
    mutationFn: () => completeMcpLogin(login.id, value.trim()),
    onSuccess: () => {
      setValue('');
      void refresh();
    },
    onError: () => {
      setValue('');
      toast.error(t('mcp.toast.loginRejected'));
    },
  });
  const cancel = useMutation({
    mutationFn: () => cancelMcpLogin(login.id),
    onSuccess: refresh,
    onError: () => toast.error(t('mcp.toast.cancelFailed')),
  });
  const boardCallback = !tokenLogin && login.callback === 'board';
  const responseForm = (
    <div className="space-y-2">
      <label
        htmlFor={'mcp-response-' + login.id}
        className="text-sm font-medium"
      >
        {tokenLogin ? t('mcp.login.tokenLabel') : t('mcp.login.callbackLabel')}
      </label>
      <Input
        id={'mcp-response-' + login.id}
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        {tokenLogin ? t('mcp.login.tokenHelp') : t('mcp.login.callbackHelp')}
      </p>
      <Button
        disabled={!value.trim() || complete.isPending}
        onClick={() => complete.mutate()}
      >
        {complete.isPending
          ? t('mcp.login.completing')
          : tokenLogin
            ? t('mcp.login.saveToken')
            : t('mcp.login.complete')}
      </Button>
    </div>
  );
  return (
    <Card data-ui="mcp-login" data-login-id={login.id}>
      <CardContent className="space-y-3 p-4">
        <CardTitle className="break-words text-base">
          {login.service} · {login.project}
        </CardTitle>
        <p role="status" className="text-sm text-muted-foreground">
          {login.state === 'starting' && t('mcp.login.starting')}
          {login.state === 'awaitingCallback' && t('mcp.login.awaiting')}
          {login.state === 'failed' && (
            <>
              {t('mcp.login.failed')}
              {login.error && (
                <>
                  : <code className="font-mono">{login.error}</code>
                </>
              )}
            </>
          )}
        </p>
        {login.state === 'awaitingCallback' &&
          (tokenLogin || login.authorizationUrl) && (
            <>
              {!tokenLogin && login.authorizationUrl && (
                <Button asChild variant="outline">
                  <a
                    href={login.authorizationUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t('mcp.login.openSignIn')}
                  </a>
                </Button>
              )}
              {boardCallback && (
                <p className="text-sm text-muted-foreground">
                  {t('mcp.login.boardHelp')}
                </p>
              )}
              {boardCallback ? (
                <details data-ui="mcp-login-manual" className="space-y-2">
                  <summary className="cursor-pointer text-sm font-medium">
                    {t('mcp.login.manualToggle')}
                  </summary>
                  <div className="mt-2">{responseForm}</div>
                </details>
              ) : (
                responseForm
              )}
            </>
          )}
        <Button
          variant="ghost"
          disabled={cancel.isPending}
          onClick={() => cancel.mutate()}
        >
          {login.state === 'failed'
            ? t('mcp.login.dismiss')
            : t('mcp.login.cancel')}
        </Button>
      </CardContent>
    </Card>
  );
}

export const Route = createFileRoute('/admin/mcp-connections')({
  component: McpConnectionsPage,
});
