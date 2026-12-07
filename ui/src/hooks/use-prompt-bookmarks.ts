import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';

import { ApiError, fetchPromptBookmarks, setPromptBookmark } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/** Server limit per user and conversation (`handlePromptBookmarkWrite`). */
const MAX_PROMPT_BOOKMARKS = 500;

/**
 * The user's personal prompt bookmarks of one conversation, with an optimistic
 * toggle. A failed request rolls back that one message and shows a toast.
 * Requests of one message are chained so a quick on/off pair reaches the
 * server in order.
 */
export function usePromptBookmarks(projectId: string, conversationId: string) {
  const { t } = useTranslation('chat-parts');
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => queryKeys.chatPromptBookmarks.all(projectId, conversationId),
    [projectId, conversationId],
  );
  const { data } = useQuery({
    queryKey,
    queryFn: () => fetchPromptBookmarks(projectId, conversationId),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const bookmarked = useMemo(() => new Set(data ?? []), [data]);

  const chainRef = useRef(new Map<string, Promise<unknown>>());
  useEffect(() => {
    const chains = chainRef.current;
    return () => chains.clear();
  }, [conversationId]);

  const toggle = useCallback(
    (messageId: string) => {
      const current = queryClient.getQueryData<string[]>(queryKey) ?? [];
      const on = !current.includes(messageId);
      const apply = (value: boolean) =>
        queryClient.setQueryData<string[]>(queryKey, (ids = []) => {
          const rest = ids.filter((id) => id !== messageId);
          return value ? [messageId, ...rest] : rest;
        });
      // A bookmarks fetch still in flight must not overwrite the toggle.
      void queryClient.cancelQueries({ queryKey });
      apply(on);
      const previous = chainRef.current.get(messageId) ?? Promise.resolve();
      const next = previous
        .then(() => setPromptBookmark(projectId, conversationId, messageId, on))
        .catch((err: unknown) => {
          apply(!on);
          toast.error(
            err instanceof ApiError && err.status === 409
              ? t('promptRail.bookmarkLimit', { count: MAX_PROMPT_BOOKMARKS })
              : t('promptRail.bookmarkFailed'),
          );
        })
        .finally(() => {
          if (chainRef.current.get(messageId) === next)
            chainRef.current.delete(messageId);
        });
      chainRef.current.set(messageId, next);
    },
    [queryClient, queryKey, projectId, conversationId, t],
  );

  return { bookmarked, toggle };
}
