import { useTranslation } from 'react-i18next';

/**
 * Sidebar placeholder shown when no conversations are loaded. A first-page
 * load failure must not read as an empty history, so it gets its own error
 * line with a Retry action, and "No conversations yet." is reserved for a
 * successful zero-row response.
 */
export function ConversationListEmptyState({
  conversationCount,
  status,
  onRetry,
}: {
  conversationCount: number;
  status: 'pending' | 'error' | 'success';
  onRetry: () => void;
}) {
  const { t } = useTranslation(['chat-parts', 'common']);
  // While the first page is pending (initial visit or Retry), show neither
  // the error nor the empty-history text.
  if (conversationCount > 0 || status === 'pending') return null;

  if (status === 'error') {
    return (
      <div
        className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground"
        data-ui="conversations-load-error"
        role="alert"
      >
        <span>{t('conversationListEmpty.loadFailed')}</span>
        <button
          type="button"
          className="hover:text-foreground"
          onClick={onRetry}
        >
          {t('common:retry')}
        </button>
      </div>
    );
  }

  return (
    <p className="px-3 py-4 text-xs text-muted-foreground">
      {t('conversationListEmpty.empty')}
    </p>
  );
}
