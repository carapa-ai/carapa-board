import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  clearWorkspaceViewContext,
  useWorkspaceViewContextSnapshot,
} from '@/lib/workspace-view-context';

/**
 * Shows the plugin workspace tab whose view the next message carries (for
 * example the Mail tab's folder, selection or open message). Only the
 * conversation the published context belongs to shows it, like the context
 * the send path snapshots; the ✕ drops it from the next message until the
 * plugin publishes a changed view.
 */
export function ComposerWorkspaceViewContext({
  conversationId,
}: {
  conversationId: string | null;
}) {
  const { t } = useTranslation('chat-parts');
  const published = useWorkspaceViewContextSnapshot();
  if (!published || published.conversationId !== conversationId) return null;
  return (
    <div
      data-ui="composer-workspace-view-context"
      className="flex max-w-full items-center gap-1.5 self-start rounded bg-muted px-1.5 py-1 text-xs"
    >
      <span className="min-w-0 truncate text-foreground">
        {published.label}
      </span>
      <button
        type="button"
        onClick={() => clearWorkspaceViewContext()}
        aria-label={t('workspaceViewContext.clear')}
        className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
      >
        <X className="size-3" />
      </button>
    </div>
  );
}
