import { CHAT_MIN_WIDTH } from './use-project-workspace-pane';
import {
  useSidebarResize,
  type SidebarResizeConfig,
} from './use-sidebar-resize';

const CONVERSATION_SIDEBAR: SidebarResizeConfig = {
  widthKey: 'conversationSidebarWidth',
  minWidth: 200,
  maxWidth: 360,
  // `null` keeps the CSS default (`w-60`) until the first drag.
  defaultWidth: null,
  // Growing is limited by the room the chat column has above its minimum.
  growRoom: (sidebar) =>
    (sidebar.parentElement
      ?.querySelector<HTMLElement>(':scope > [data-ui="chat-project-surface"]')
      ?.getBoundingClientRect().width ?? Infinity) - CHAT_MIN_WIDTH,
};

/** Resize state for the desktop conversation sidebar. */
export function useConversationSidebarResize() {
  return useSidebarResize<HTMLDivElement>(CONVERSATION_SIDEBAR);
}
