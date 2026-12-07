import { useState } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Check, Copy, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { copyToClipboard } from '@/lib/utils';
import type { Project, StageDefinition } from '@/types';

const DISMISS_KEY_PREFIX = 'carapa-pipeline-notice-dismissed:';

// Dismissal is per user and covers every project. It lives in localStorage like
// the theme and language preferences, so it shows again once on another device.
const dismissKey = (userId: string) => `${DISMISS_KEY_PREFIX}${userId}`;

function isDismissed(userId: string): boolean {
  try {
    return window.localStorage.getItem(dismissKey(userId)) === '1';
  } catch {
    // localStorage can be unavailable (private mode, blocked storage)
    return false;
  }
}

function persistDismissal(userId: string): void {
  try {
    window.localStorage.setItem(dismissKey(userId), '1');
  } catch {
    // The notice stays hidden for this page view only.
  }
}

/** True when the effective stages hold no Testing or Review stage. */
export function lacksVerificationStages(stages: StageDefinition[]): boolean {
  return !stages.some(
    (stage) => stage.type === 'testing' || stage.type === 'review',
  );
}

/** Same owner rule as `canManageProject` in the project settings dialog. */
export function canSeePipelineNotice(
  project: Project | undefined,
  user: { id: string; role?: string } | null | undefined,
): boolean {
  return !!(
    project &&
    user &&
    (user.role === 'admin' || (project.userId && project.userId === user.id))
  );
}

/**
 * Informational hint above the board columns for a project without Testing or
 * Review stages. The caller decides when it applies; this owns the dismissal.
 */
export function PipelineSetupNotice({
  userId,
  onOpenSettings,
}: {
  userId: string;
  onOpenSettings: () => void;
}) {
  const { t } = useTranslation('board');
  // Hides the notice for this view even when the dismissal cannot be stored.
  const [dismissed, setDismissed] = useState(false);
  const [copied, setCopied] = useState(false);

  if (dismissed || isDismissed(userId)) return null;

  const setupPrompt = t('pipelineNotice.setupPrompt');

  return (
    <div
      data-ui="pipeline-setup-notice"
      className="mx-3 mt-3 flex flex-shrink-0 items-start gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground"
    >
      <div className="min-w-0 flex-1 space-y-2">
        <p>
          <Trans
            i18nKey="pipelineNotice.body"
            ns="board"
            values={{ prompt: setupPrompt }}
            components={{
              code: (
                <code className="rounded bg-muted px-1 py-0.5 text-foreground" />
              ),
            }}
          />
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            data-ui="pipeline-setup-notice-copy"
            onClick={async () => {
              if (await copyToClipboard(setupPrompt)) {
                setCopied(true);
              }
            }}
          >
            {copied ? (
              <Check className="mr-1 size-3.5" />
            ) : (
              <Copy className="mr-1 size-3.5" />
            )}
            {copied
              ? t('pipelineNotice.copied')
              : t('pipelineNotice.copyPrompt')}
          </Button>
          <button
            type="button"
            data-ui="pipeline-setup-notice-settings"
            className="underline underline-offset-2 hover:text-foreground"
            onClick={onOpenSettings}
          >
            {t('pipelineNotice.openSettings')}
          </button>
        </div>
      </div>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="size-6 flex-shrink-0"
        data-ui="pipeline-setup-notice-dismiss"
        aria-label={t('pipelineNotice.dismiss')}
        onClick={() => {
          persistDismissal(userId);
          setDismissed(true);
        }}
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}
