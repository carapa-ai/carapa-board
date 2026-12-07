import {
  readStoredSidebarWidth,
  useSidebarResize,
  type SidebarResizeConfig,
} from './use-sidebar-resize';

export const GLOBAL_SIDEBAR_DEFAULT_WIDTH = 320;
/** The area right of the sidebar never gets narrower than this when dragging. */
const MAIN_MIN_WIDTH = 600;

const GLOBAL_SIDEBAR: SidebarResizeConfig = {
  widthKey: 'globalSidebarWidth',
  minWidth: 256,
  maxWidth: 480,
  defaultWidth: GLOBAL_SIDEBAR_DEFAULT_WIDTH,
  growRoom: (sidebar) =>
    (sidebar.parentElement
      ?.querySelector<HTMLElement>(':scope > main')
      ?.getBoundingClientRect().width ?? Infinity) - MAIN_MIN_WIDTH,
};

/** Desktop width of the global sidebar as of the last completed drag. */
export function readGlobalSidebarWidth(): number {
  return readStoredSidebarWidth(GLOBAL_SIDEBAR, GLOBAL_SIDEBAR_DEFAULT_WIDTH);
}

/** Resize state for the desktop global sidebar. */
export function useGlobalSidebarResize() {
  return useSidebarResize<HTMLElement>(GLOBAL_SIDEBAR);
}
