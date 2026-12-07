import { stopChatAgent } from '@/lib/api';
import { useStore } from '@/store';

/**
 * Stop a conversation's run and clear this tab's running state when the server
 * reports nothing was left to stop (`stopped: false`) or that the run had
 * already published its completion (`settled`), which this tab may have missed.
 *
 * The acknowledgement applies only to the stream that was active when Stop was
 * sent: a newer turn started elsewhere before this reply arrives keeps running.
 * `reconciled` tells the caller whether the stale run was the one cleared;
 * `superseded` tells it that a different stream is active by the time the
 * reply arrives, so the Stop request no longer concerns the current run.
 */
export async function stopChatRun(
  projectId: string,
  conversationId: string,
): Promise<{ reconciled: boolean; superseded: boolean }> {
  const stoppedStreamKey =
    useStore.getState().activeStreamKeyByConv[conversationId];
  const result = await stopChatAgent(projectId, conversationId);
  const state = useStore.getState();
  const activeKey = state.activeStreamKeyByConv[conversationId];
  const superseded = activeKey !== undefined && activeKey !== stoppedStreamKey;
  if (!result || (result.stopped && !result.settled) || superseded) {
    return { reconciled: false, superseded };
  }
  state.setChatRunning(conversationId, false);
  if (stoppedStreamKey) state.markChatOutputCompleted(stoppedStreamKey);
  return { reconciled: true, superseded: false };
}
