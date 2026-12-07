import { useEffect } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  clearPublishedSelectedElement,
  useOpenFileContextSnapshot,
} from '@/lib/open-file-context';

/**
 * Shows the element selected in the Visual HTML editor, which the next message
 * carries to the agent. Only the conversation the tab's context belongs to
 * shows it, like the context the send path snapshots.
 */
export function ComposerSelectedElement({
  conversationId,
}: {
  conversationId: string | null;
}) {
  const { t } = useTranslation('chat-parts');
  const published = useOpenFileContextSnapshot();
  if (!published || published.conversationId !== conversationId) return null;
  const { path, selection, selectedElement } = published.context;
  if (!selectedElement || !selection) return null;
  const { start, end } = selection;
  const lines =
    end.line === start.line
      ? t('selectedElement.line', { line: start.line })
      : t('selectedElement.lines', { start: start.line, end: end.line });
  return (
    <div
      data-ui="composer-selected-element"
      className="flex max-w-full items-center gap-1.5 self-start rounded bg-muted px-1.5 py-1 text-xs"
    >
      <span className="min-w-0 truncate text-foreground">
        {`<${selectedElement.tag}> ${path.split('/').pop()} · ${lines}`}
      </span>
      <button
        type="button"
        onClick={() => clearPublishedSelectedElement(published.key)}
        aria-label={t('selectedElement.clear')}
        className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

/** Says why a message was not sent: the open file's draft could not be saved. */
export function ComposerOpenFileSaveError({
  conversationId,
  failed,
  onResolved,
}: {
  conversationId: string | null;
  failed: boolean;
  /** The failure no longer applies: the draft is saved or gone, or the conversation or file changed. */
  onResolved: () => void;
}) {
  const { t } = useTranslation('chat-parts');
  const published = useOpenFileContextSnapshot();
  const applies =
    !!published &&
    published.conversationId === conversationId &&
    !!published.context.unsavedChanges;
  useEffect(() => {
    if (failed && !applies) onResolved();
  }, [applies, failed, onResolved]);
  if (!failed || !applies) return null;
  return (
    <div
      role="alert"
      data-ui="composer-open-file-save-error"
      className="rounded bg-destructive/10 px-2 py-1 text-xs text-destructive"
    >
      {t('selectedElement.saveError', {
        file: published.context.path.split('/').pop(),
      })}
    </div>
  );
}
