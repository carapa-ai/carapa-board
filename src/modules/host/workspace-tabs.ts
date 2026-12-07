/**
 * Host API for agent tools that show a workspace tab of their own project:
 * `showWorkspaceTab` (plus its input/result types and limits) from
 * `src/modules/tools/show-user.ts`, the same module `show_in_app` resolves its
 * conversation and recipient through. Files here contain only re-exports of core
 * symbols (the module boundary guard allows the plugin server part to import them).
 */
export {
  showWorkspaceTab,
  SHOW_WORKSPACE_TAB_MAX_PARAMS_BYTES,
  SHOW_WORKSPACE_TAB_MAX_TAB_CHARS,
} from '../tools/show-user.js';
export type {
  ShowUserTargetDeps,
  ShowWorkspaceTabDeps,
  ShowWorkspaceTabInput,
  ShowWorkspaceTabResult,
} from '../tools/show-user.js';
