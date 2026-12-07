import { Copy, Terminal } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { useSandboxSsh, useSetSandboxSsh } from '@/hooks/use-sandbox';
import {
  sandboxCoordinates,
  sandboxLifecycleIsManaged,
} from '@/lib/sandbox-settings';
import type { SandboxSshStatus } from '@/lib/api';
import type { Project } from '@/types';
import { AppliesImmediately } from './project-settings/shared';

export function SandboxSshLink({ ssh }: { ssh?: SandboxSshStatus }) {
  const { t } = useTranslation('project-infra');
  if (!ssh?.running || !ssh.host || !ssh.port || !ssh.command) return null;
  return (
    <button
      type="button"
      className="inline-flex max-w-full items-center gap-1 text-xs md:text-sm text-muted-foreground hover:text-foreground"
      data-ui="sandbox-ssh-link"
      title={
        ssh.ingress
          ? t('ssh.link.titleIngress', { command: ssh.command })
          : t('ssh.link.titleDirect', { command: ssh.command })
      }
      aria-label={t('ssh.link.ariaLabel', {
        address: `${ssh.host}:${ssh.port}`,
      })}
      onClick={() =>
        navigator.clipboard.writeText(ssh.command!).then(
          () =>
            toast.success(
              ssh.ingress
                ? t('ssh.link.copiedIngress')
                : t('ssh.link.copiedDirect'),
            ),
          () => toast.error(t('ssh.link.copyFailed')),
        )
      }
    >
      <Terminal className="size-3 shrink-0" />
      <span className="truncate">
        SSH {ssh.host}:{ssh.port}
      </span>
      <Copy className="size-2.5 shrink-0" />
    </button>
  );
}

export function SandboxSshSettings({
  project,
  disabled = false,
  saveFirst = false,
}: {
  project?: Project;
  /** Editing disabled: inherited sandbox or unsaved sandbox edits. */
  disabled?: boolean;
  /** Only for unsaved sandbox edits — not for an inherited sandbox, where the status line already says who owns it. */
  saveFirst?: boolean;
}) {
  const { t } = useTranslation('project-infra');
  const { stack } = sandboxCoordinates(project);
  const status = useSandboxSsh(stack, project?.folder);
  const mutation = useSetSandboxSsh(stack, project?.folder ?? '');
  const enabled =
    status.data?.enabled ?? project?.settings?.sshEnabled ?? false;
  const managed = sandboxLifecycleIsManaged(project);
  return (
    <div className="space-y-2 rounded-md border p-3" id="settings-sandbox-ssh">
      <div className="flex items-center gap-2">
        <Checkbox
          id="settings-sandbox-ssh-enabled"
          checked={enabled}
          disabled={
            disabled ||
            !managed ||
            !status.data?.supported ||
            status.isFetching ||
            mutation.isPending
          }
          onCheckedChange={(value) => mutation.mutate(value === true)}
        />
        <label
          htmlFor="settings-sandbox-ssh-enabled"
          className="text-sm font-medium"
        >
          {t('ssh.enable')}
        </label>
        <AppliesImmediately />
      </div>
      <p className="text-xs text-muted-foreground" role="status">
        {mutation.isPending
          ? t('ssh.status.applying')
          : status.isPending
            ? t('ssh.status.checking')
            : status.isError
              ? status.error.message
              : !managed
                ? t('ssh.status.notOwner')
                : !status.data?.supported
                  ? t('ssh.status.unsupported')
                  : status.data.error
                    ? status.data.error
                    : status.data.running
                      ? t('ssh.status.running')
                      : enabled
                        ? t('ssh.status.enabledStopped')
                        : t('ssh.status.disabled')}
      </p>
      {status.isError && (
        <Button variant="outline" size="sm" onClick={() => status.refetch()}>
          {t('common:retry')}
        </Button>
      )}
      {enabled &&
        status.data?.containerRunning &&
        !status.data.running &&
        managed &&
        !disabled && (
          <Button
            variant="outline"
            size="sm"
            disabled={mutation.isPending}
            onClick={() => mutation.mutate(true)}
          >
            {t('ssh.retryStart')}
          </Button>
        )}
      <SandboxSshLink ssh={status.data} />
      <p className="text-xs text-muted-foreground">
        {t('ssh.hint', {
          connect: status.data?.ingress
            ? t('ssh.hintIngress')
            : t('ssh.hintDirect'),
        })}
      </p>
      {saveFirst && (
        <p className="text-xs text-muted-foreground">{t('ssh.saveFirst')}</p>
      )}
    </div>
  );
}
