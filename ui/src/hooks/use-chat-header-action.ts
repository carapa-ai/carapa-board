import { useEffect, useRef } from 'react';
import { create } from 'zustand';

interface ChatHeaderAction {
  onNewChat: () => void;
  disabled: boolean;
}

interface ChatHeaderActionState {
  registration: ChatHeaderAction | null;
}

/**
 * The mounted ChatPage publishes its New chat action here so the shared top
 * navbar can render it in the primary CTA slot on mobile and while the
 * desktop conversation list is collapsed.
 */
export const useChatHeaderActionStore = create<ChatHeaderActionState>(() => ({
  registration: null,
}));

/**
 * Registers the chat page's New chat action with the header while `enabled`,
 * and removes it on unmount, when disabled, or when the action changes
 * (re-registered with the new state).
 */
export function useRegisterChatHeaderAction(
  onNewChat: () => void,
  disabled: boolean,
  enabled = true,
) {
  const onNewChatRef = useRef(onNewChat);
  onNewChatRef.current = onNewChat;
  useEffect(() => {
    if (!enabled) return;
    const registration: ChatHeaderAction = {
      onNewChat: () => onNewChatRef.current(),
      disabled,
    };
    useChatHeaderActionStore.setState({ registration });
    return () => {
      // Only clear our own registration; a newly mounted page may already
      // have replaced it.
      if (useChatHeaderActionStore.getState().registration === registration) {
        useChatHeaderActionStore.setState({ registration: null });
      }
    };
  }, [disabled, enabled]);
}
