import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, PlugZap } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { EditGrantDialog } from '@/components/account/edit-grant-dialog';
import { fetchOAuthGrants, revokeOAuthGrant, type OAuthGrant } from '@/lib/api';
import { describeOAuthTarget, oauthResourcePath } from '@/lib/oauth-display';
import { uiLocale } from '@/lib/i18n';

const GRANTS_KEY = ['oauth', 'grants'] as const;

/** One line: "3 projects, 1 read & write: A, B, C" (full list in the tooltip). */
function describeGrantTargets(
  t: TFunction<'account-preferences'>,
  targets: OAuthGrant['targets'],
): string {
  const writable = targets.filter((target) => target.access === 'write').length;
  const access =
    writable === 0
      ? t('clients.targets.readOnly')
      : writable === targets.length
        ? t('clients.targets.readWrite')
        : t('clients.targets.someReadWrite', { count: writable });
  const names = targets.map((target) => describeTarget(t, target)).join(', ');
  const projects = t('clients.targets.projects', { count: targets.length });
  return t('clients.targets.summary', { projects, access, names });
}

function describeTarget(
  t: TFunction<'account-preferences'>,
  target: OAuthGrant['targets'][number],
): string {
  return describeOAuthTarget(target, target.name, (label) =>
    t('clients.mainWorkspace', { name: label }),
  );
}

export function ConnectedClientsCard() {
  const { t } = useTranslation('account-preferences');
  const formatDate = (iso: string | null): string =>
    iso ? new Date(iso).toLocaleString(uiLocale()) : t('clients.never');
  const queryClient = useQueryClient();
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [editing, setEditing] = useState<OAuthGrant | null>(null);

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: GRANTS_KEY,
    queryFn: fetchOAuthGrants,
    staleTime: 10_000,
  });

  const revokeMutation = useMutation({
    mutationFn: (grantId: string) => revokeOAuthGrant(grantId),
    onSuccess: (_result, grantId) => {
      queryClient.setQueryData<OAuthGrant[]>(GRANTS_KEY, (current) =>
        current?.filter((grant) => grant.id !== grantId),
      );
      setConfirmingId(null);
      toast.success(t('clients.revoked'));
    },
    onError: (err: any) => {
      toast.error(err?.message ?? t('clients.revokeFailed'));
    },
  });

  const grants = data ?? [];

  return (
    <Card data-ui="connected-mcp-clients">
      <CardContent className="p-6 space-y-4">
        <CardTitle className="text-base">{t('clients.title')}</CardTitle>

        {isLoading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('clients.loading')}
          </p>
        ) : error ? (
          <div className="space-y-3">
            <p className="text-sm text-destructive">
              {t('clients.loadFailed', {
                message: (error as any)?.message ?? t('clients.unknownError'),
              })}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => refetch()}
              disabled={isFetching}
            >
              {isFetching ? t('clients.retrying') : t('common:retry')}
            </Button>
          </div>
        ) : grants.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('clients.empty')}</p>
        ) : (
          grants.map((grant) => (
            <div
              key={grant.id}
              data-ui="connected-mcp-client"
              data-grant-id={grant.id}
              className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-muted/30 p-3"
            >
              <div className="min-w-0 flex-1 basis-56 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <PlugZap className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate text-sm font-medium">
                    {grant.clientName}
                  </span>
                </div>
                <p
                  data-ui="connected-mcp-client-targets"
                  className="truncate text-xs text-muted-foreground"
                  title={grant.targets
                    .map(
                      (target) =>
                        `${describeTarget(t, target)} (${t(`clients.access.${target.access}`)})`,
                    )
                    .join('\n')}
                >
                  {describeGrantTargets(t, grant.targets)}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {oauthResourcePath(grant.resource)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('clients.dates', {
                    created: formatDate(grant.createdAt),
                    lastUsed: formatDate(grant.lastUsedAt),
                    expires: formatDate(grant.expiresAt),
                  })}
                </p>
              </div>

              {confirmingId === grant.id ? (
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={revokeMutation.isPending}
                    onClick={() => revokeMutation.mutate(grant.id)}
                  >
                    {revokeMutation.isPending
                      ? t('clients.revoking')
                      : t('clients.confirmRevoke')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={revokeMutation.isPending}
                    onClick={() => setConfirmingId(null)}
                  >
                    {t('common:cancel')}
                  </Button>
                </div>
              ) : (
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setEditing(grant)}
                  >
                    {t('common:edit')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setConfirmingId(grant.id)}
                  >
                    {t('clients.revoke')}
                  </Button>
                </div>
              )}
            </div>
          ))
        )}

        <p className="border-t pt-2 text-xs text-muted-foreground">
          {t('clients.footer')}
        </p>
      </CardContent>
      <EditGrantDialog
        grant={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void queryClient.invalidateQueries({ queryKey: GRANTS_KEY });
        }}
      />
    </Card>
  );
}
