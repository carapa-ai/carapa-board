import { useState } from 'react';
import type { TFunction } from 'i18next';
import { Trans, useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectItem } from '@/components/ui/select';
import { FieldRow } from '@/components/ui/field-row';
import { QueryErrorState } from '@/components/layout/query-error-state';
import { confirmAction } from '@/components/confirm-dialog';
import { useQueryLoadState } from '@/lib/use-query-load-state';
import {
  ApiError,
  fetchProjectCodeAccess,
  removeProjectCodeAccess,
  saveProjectCodeAccess,
  updateProjectCodeAccess,
  type ProjectCodeAccessChange,
  type ProjectCodeAccessView,
  type ProjectKeyRule,
  type ProjectTokenAuth,
} from '@/lib/api';
import { SettingsSection } from './shared';

type Service = 'gitlab' | 'github' | 'custom';
type TokenPlacement = ProjectTokenAuth['type'];
type Integration = ProjectCodeAccessView['accounts'][number];

const PRESET_NAMES: Record<string, string> = {
  gitlab: 'GitLab',
  github: 'GitHub',
};
const SERVER_PLACEHOLDER: Record<string, string> = {
  gitlab: 'https://gitlab.example.com',
  github: 'https://github.com',
};
const PLACEMENT_TYPES: TokenPlacement[] = [
  'bearer',
  'header',
  'basic',
  'query',
];

type InfraT = TFunction<'project-infra'>;

/** The relay route an integration answers on. */
const routeOf = (a: Integration) => a.route ?? a.provider;

function placementText(auth: ProjectTokenAuth | undefined, t: InfraT): string {
  if (!auth || auth.type === 'bearer') {
    return t('integrations.codeAccess.placementText.bearer');
  }
  if (auth.type === 'header') {
    return t('integrations.codeAccess.placementText.header', {
      name: auth.name,
    });
  }
  if (auth.type === 'basic') {
    return t('integrations.codeAccess.placementText.basic', {
      username: auth.username,
    });
  }
  return t('integrations.codeAccess.placementText.query', { name: auth.name });
}

const rulesText = (rules: ProjectKeyRule[] = []) =>
  rules.map((rule) => `${rule.method} ${rule.path}`).join('\n');

/** One `METHOD /path` per line; returns the first unreadable line instead. */
function parseRules(
  text: string,
  t: InfraT,
  allowEmpty = false,
): ProjectKeyRule[] | string {
  const rules: ProjectKeyRule[] = [];
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^([A-Za-z]+)\s+(\/\S*)$/.exec(line);
    if (!match)
      return t('integrations.codeAccess.rules.invalidLine', {
        line: index + 1,
      });
    rules.push({ method: match[1].toUpperCase(), path: match[2] });
  }
  return rules.length || allowEmpty
    ? rules
    : t('integrations.codeAccess.rules.none');
}

/** The API call that creates issues in one GitLab project or GitHub repository. */
function createIssuesRule(service: string, target: string): string | null {
  const value = target.trim();
  if (service === 'gitlab')
    return /^\d+$/.test(value) ? `POST /api/v4/projects/${value}/issues` : null;
  if (service === 'github')
    return /^[\w.-]+\/[\w.-]+$/.test(value)
      ? `POST /repos/${value}/issues`
      : null;
  return null;
}

function RulesEditor({
  service,
  value,
  onChange,
  idPrefix,
}: {
  service: string;
  value: string;
  onChange: (value: string) => void;
  idPrefix: string;
}) {
  const { t } = useTranslation('project-infra');
  const [target, setTarget] = useState('');
  const preset = service === 'gitlab' || service === 'github';
  const rule = createIssuesRule(service, target);
  const issuesTarget =
    service === 'gitlab'
      ? t('integrations.codeAccess.rules.issuesTargetGitlab')
      : 'owner/repository';
  return (
    <div className="space-y-2">
      <label className="text-sm font-medium" htmlFor={`${idPrefix}-rules`}>
        {t('integrations.codeAccess.rules.label')}
      </label>
      <Textarea
        id={`${idPrefix}-rules`}
        className="font-mono"
        rows={3}
        placeholder={
          service === 'gitlab'
            ? 'POST /api/v4/projects/99/issues'
            : service === 'github'
              ? 'POST /repos/owner/repository/issues'
              : 'POST /contacts'
        }
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {preset && (
        <FieldRow compact className="flex-wrap">
          <Input
            aria-label={issuesTarget}
            className="w-48"
            placeholder={issuesTarget}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={!rule}
            onClick={() => {
              if (!rule) return;
              onChange(value.trim() ? `${value.trim()}\n${rule}` : rule);
              setTarget('');
            }}
          >
            {t('integrations.codeAccess.rules.addCreateIssues')}
          </Button>
        </FieldRow>
      )}
      <p className="text-xs text-muted-foreground">
        <Trans
          i18nKey="integrations.codeAccess.rules.hint"
          ns="project-infra"
          values={{
            other: preset
              ? t('integrations.codeAccess.rules.otherKept')
              : t('integrations.codeAccess.rules.otherRefused'),
          }}
          components={{ code: <code /> }}
        />
      </p>
    </div>
  );
}

function IntegrationRow({
  projectId,
  integration,
  onChanged,
}: {
  projectId: string;
  integration: Integration;
  onChanged: (view: ProjectCodeAccessChange) => void;
}) {
  const { t } = useTranslation('project-infra');
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(rulesText(integration.allow));
  const [error, setError] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: (allow: ProjectKeyRule[]) =>
      updateProjectCodeAccess(projectId, integration.id, allow),
    onSuccess: (view) => {
      onChanged(view);
      setEditing(false);
    },
    onError: (err) => setError(err.message),
  });
  const remove = useMutation({
    mutationFn: () => removeProjectCodeAccess(projectId, integration.id),
    onSuccess: onChanged,
    onError: (err) => setError(err.message),
  });
  const route = routeOf(integration);
  const preset = PRESET_NAMES[integration.provider];
  const rejected = integration.keyCheck === 'rejected';
  return (
    <div
      data-ui="project-integration"
      data-account-id={integration.id}
      className="space-y-2 rounded-md border border-border px-3 py-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words text-sm font-medium">
            {preset
              ? `${preset} · ${integration.host}`
              : `/${route} → https://${integration.host}${integration.pathPrefix ?? ''}`}
          </p>
          <p
            className={`text-xs ${rejected ? 'text-destructive' : 'text-muted-foreground'}`}
          >
            {rejected
              ? t('integrations.codeAccess.row.rejected')
              : integration.state === 'connected'
                ? [
                    t('integrations.codeAccess.row.tokenSaved'),
                    !preset && placementText(integration.auth, t),
                    integration.expiresAt &&
                      t('integrations.codeAccess.row.expires', {
                        date: integration.expiresAt,
                      }),
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : t('integrations.codeAccess.row.tokenMissing')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setText(rulesText(integration.allow));
              setError(null);
              setEditing(!editing);
            }}
          >
            {t('integrations.codeAccess.row.editCalls')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="text-destructive hover:text-destructive hover:bg-destructive/10"
            disabled={remove.isPending}
            onClick={async () => {
              const confirmed = await confirmAction(
                preset
                  ? t('integrations.codeAccess.row.removePresetBody')
                  : t('integrations.codeAccess.row.removeBody', { route }),
                {
                  title: t('integrations.codeAccess.row.removeTitle', {
                    route,
                  }),
                  confirmLabel: t('integrations.codeAccess.row.remove'),
                  destructive: true,
                },
              );
              if (confirmed) remove.mutate();
            }}
          >
            {remove.isPending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              t('integrations.codeAccess.row.remove')
            )}
          </Button>
        </div>
      </div>
      {integration.mcpPath && (
        <p
          data-ui="project-integration-mcp"
          className="break-all text-xs text-muted-foreground"
        >
          <Trans
            i18nKey="integrations.codeAccess.row.mcpEndpoint"
            ns="project-infra"
            values={{ path: `/${route}${integration.mcpPath}` }}
            components={{ code: <code className="font-mono" /> }}
          />
        </p>
      )}
      {editing ? (
        <div className="space-y-2">
          <RulesEditor
            service={integration.provider}
            value={text}
            onChange={setText}
            idPrefix={`project-integration-${integration.id}`}
          />
          <Button
            size="sm"
            disabled={update.isPending}
            onClick={() => {
              const rules = parseRules(text, t, Boolean(integration.mcpPath));
              if (typeof rules === 'string') return setError(rules);
              setError(null);
              update.mutate(rules);
            }}
          >
            {update.isPending && <Loader2 className="size-3.5 animate-spin" />}
            {t('integrations.codeAccess.row.saveCalls')}
          </Button>
        </div>
      ) : (
        integration.allow &&
        integration.allow.length > 0 && (
          <ul className="space-y-0.5 font-mono text-xs">
            {integration.allow.map((rule) => (
              <li key={`${rule.method} ${rule.path}`} className="break-all">
                {rule.method} {rule.path}
              </li>
            ))}
          </ul>
        )
      )}
      <p className="break-words text-xs text-muted-foreground">
        {t('integrations.codeAccess.row.containers', {
          list: integration.containers?.join(', '),
        })}
      </p>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

/**
 * Tokens this project's sandbox containers may use for other services, limited
 * to the API calls listed. CarapaBox keeps each token; the api-relay adds it.
 */
export function ProjectIntegrationsSection({
  projectId,
}: {
  projectId: string;
}) {
  const { t } = useTranslation('project-infra');
  const queryClient = useQueryClient();
  const queryKey = ['project-integrations', projectId];
  const query = useQuery({
    queryKey,
    queryFn: () => fetchProjectCodeAccess(projectId),
  });
  const load = useQueryLoadState([query]);
  const [service, setService] = useState<Service>('gitlab');
  const [host, setHost] = useState('');
  const [route, setRoute] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [mcpPath, setMcpPath] = useState('');
  const [placement, setPlacement] = useState<TokenPlacement>('bearer');
  const [placementName, setPlacementName] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [rules, setRules] = useState('');
  const [error, setError] = useState<string | null>(null);
  const onChanged = (view: ProjectCodeAccessChange) =>
    view.accounts
      ? queryClient.setQueryData(queryKey, view)
      : queryClient.invalidateQueries({ queryKey });
  const save = useMutation({
    mutationFn: (input: Parameters<typeof saveProjectCodeAccess>[1]) =>
      saveProjectCodeAccess(projectId, input),
    onSuccess: (view) => {
      onChanged(view);
      setApiKey('');
      setRules('');
      setMcpPath('');
      setError(null);
    },
    onError: (err) => setError(err.message),
  });
  const custom = service === 'custom';
  const routeName = custom ? route.trim() : service;
  const existing = query.data?.accounts.find((a) => routeOf(a) === routeName);

  const submit = () => {
    const trimmedMcpPath = custom ? mcpPath.trim() : '';
    const allow = parseRules(rules, t, Boolean(trimmedMcpPath));
    if (typeof allow === 'string') return setError(allow);
    setError(null);
    const apiKeyValue = apiKey.trim();
    if (!custom) {
      // An empty server keeps the one this project's integration already uses.
      save.mutate({
        provider: service,
        host: host.trim() || (existing ? `https://${existing.host}` : ''),
        apiKey: apiKeyValue,
        allow,
      });
      return;
    }
    const name = placementName.trim();
    const auth: ProjectTokenAuth =
      placement === 'bearer'
        ? { type: 'bearer' }
        : placement === 'basic'
          ? { type: 'basic', username: name }
          : placement === 'header'
            ? { type: 'header', name: name.toLowerCase() }
            : { type: 'query', name };
    save.mutate({
      provider: 'custom',
      route: route.trim(),
      baseUrl: baseUrl.trim(),
      auth,
      apiKey: apiKeyValue,
      allow,
      ...(trimmedMcpPath ? { mcpPath: trimmedMcpPath } : {}),
    });
  };

  // Only the owner of the project that owns the sandbox may see this section.
  if (query.error instanceof ApiError && query.error.status === 403)
    return null;

  return (
    <SettingsSection
      name="project-integrations"
      title={t('integrations.codeAccess.title')}
      appliesImmediately
      description={
        <Trans
          i18nKey="integrations.codeAccess.description"
          ns="project-infra"
          values={{
            relayUrl: 'http://api-relay:8080/<name>/…',
            example: '/gitlab',
          }}
          components={{ code: <code /> }}
        />
      }
    >
      {load.phase === 'loading' ? (
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      ) : load.phase === 'error' ? (
        <QueryErrorState
          compact
          title={t('integrations.codeAccess.unavailable')}
          error={load.error}
          onRetry={load.retry}
          isRetrying={load.isRetrying}
        />
      ) : (
        <div className="space-y-4" data-ui="project-integrations">
          <p className="text-xs text-muted-foreground">
            {t('integrations.codeAccess.sandboxInstance', {
              stack: query.data?.sandbox.stack,
              instance: query.data?.sandbox.instance,
            })}
          </p>
          {query.data?.accounts.map((integration) => (
            <IntegrationRow
              key={integration.id}
              projectId={projectId}
              integration={integration}
              onChanged={onChanged}
            />
          ))}
          <div
            className="space-y-3 rounded-md border border-border px-3 py-3"
            data-ui="project-integration-form"
          >
            <p className="text-sm font-medium">
              {existing
                ? t('integrations.codeAccess.form.replace', {
                    route: routeName,
                  })
                : t('integrations.codeAccess.form.add')}
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <label
                  className="text-sm font-medium"
                  htmlFor="project-integration-service"
                >
                  {t('integrations.codeAccess.form.service')}
                </label>
                <Select
                  id="project-integration-service"
                  className="w-full"
                  value={service}
                  onValueChange={(value) => setService(value as Service)}
                >
                  <SelectItem value="gitlab">GitLab</SelectItem>
                  <SelectItem value="github">GitHub</SelectItem>
                  <SelectItem value="custom">
                    {t('integrations.codeAccess.form.otherService')}
                  </SelectItem>
                </Select>
              </div>
              {custom ? (
                <div className="space-y-2">
                  <label
                    className="text-sm font-medium"
                    htmlFor="project-integration-route"
                  >
                    {t('integrations.codeAccess.form.name')}
                  </label>
                  <Input
                    id="project-integration-route"
                    placeholder="crm"
                    value={route}
                    onChange={(e) => setRoute(e.target.value.toLowerCase())}
                  />
                </div>
              ) : (
                <div className="space-y-2">
                  <label
                    className="text-sm font-medium"
                    htmlFor="project-integration-host"
                  >
                    {t('integrations.codeAccess.form.server')}
                  </label>
                  <Input
                    id="project-integration-host"
                    placeholder={
                      existing
                        ? `https://${existing.host}`
                        : SERVER_PLACEHOLDER[service]
                    }
                    value={host}
                    onChange={(e) => setHost(e.target.value)}
                  />
                </div>
              )}
            </div>
            {custom && (
              <>
                <div className="space-y-2">
                  <label
                    className="text-sm font-medium"
                    htmlFor="project-integration-base-url"
                  >
                    {t('integrations.codeAccess.form.baseUrl')}
                  </label>
                  <Input
                    id="project-integration-base-url"
                    placeholder="https://api.example.com/v1"
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    <Trans
                      i18nKey="integrations.codeAccess.form.baseUrlHint"
                      ns="project-infra"
                      values={{
                        relayUrl: `http://api-relay:8080/${route.trim() || 'name'}/…`,
                      }}
                      components={{ code: <code /> }}
                    />
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-2">
                    <label
                      className="text-sm font-medium"
                      htmlFor="project-integration-placement"
                    >
                      {t('integrations.codeAccess.form.tokenSentAs')}
                    </label>
                    <Select
                      id="project-integration-placement"
                      className="w-full"
                      value={placement}
                      onValueChange={(value) =>
                        setPlacement(value as TokenPlacement)
                      }
                    >
                      {PLACEMENT_TYPES.map((key) => (
                        <SelectItem key={key} value={key}>
                          {t(`integrations.codeAccess.placements.${key}`)}
                        </SelectItem>
                      ))}
                    </Select>
                  </div>
                  {placement !== 'bearer' && (
                    <div className="space-y-2">
                      <label
                        className="text-sm font-medium"
                        htmlFor="project-integration-placement-name"
                      >
                        {placement === 'header'
                          ? t('integrations.codeAccess.form.headerName')
                          : placement === 'basic'
                            ? t('integrations.codeAccess.form.userName')
                            : t('integrations.codeAccess.form.paramName')}
                      </label>
                      <Input
                        id="project-integration-placement-name"
                        placeholder={
                          placement === 'header'
                            ? 'x-api-key'
                            : placement === 'basic'
                              ? 'api'
                              : 'api_key'
                        }
                        value={placementName}
                        onChange={(e) => setPlacementName(e.target.value)}
                      />
                    </div>
                  )}
                </div>
                <div className="space-y-2">
                  <label
                    className="text-sm font-medium"
                    htmlFor="project-integration-mcp-path"
                  >
                    {t('integrations.codeAccess.form.mcpPath')}
                  </label>
                  <Input
                    id="project-integration-mcp-path"
                    className="font-mono"
                    placeholder={t(
                      'integrations.codeAccess.form.mcpPathPlaceholder',
                    )}
                    maxLength={200}
                    value={mcpPath}
                    onChange={(e) => setMcpPath(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t('integrations.codeAccess.form.mcpPathHint')}
                  </p>
                </div>
              </>
            )}
            <div className="space-y-2">
              <label
                className="text-sm font-medium"
                htmlFor="project-integration-token"
              >
                {t('integrations.codeAccess.form.accessToken')}
              </label>
              <Input
                id="project-integration-token"
                type="password"
                autoComplete="off"
                placeholder={
                  service === 'gitlab'
                    ? t('integrations.codeAccess.form.tokenPlaceholderGitlab')
                    : service === 'github'
                      ? t('integrations.codeAccess.form.tokenPlaceholderGithub')
                      : t('integrations.codeAccess.form.tokenPlaceholderCustom')
                }
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
              />
            </div>
            <RulesEditor
              service={service}
              value={rules}
              onChange={setRules}
              idPrefix="project-integration-new"
            />
            <Button
              size="sm"
              disabled={save.isPending || !apiKey.trim()}
              onClick={submit}
            >
              {save.isPending && <Loader2 className="size-3.5 animate-spin" />}
              {t('integrations.codeAccess.form.save')}
            </Button>
            {error && <p className="text-xs text-destructive">{error}</p>}
          </div>
        </div>
      )}
    </SettingsSection>
  );
}
