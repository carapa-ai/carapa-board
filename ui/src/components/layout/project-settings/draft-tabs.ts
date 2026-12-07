import type { ProjectSettings } from '@/types';

/** Tabs whose fields are saved by the footer Save button. */
export type DraftTab =
  | 'general'
  | 'agents'
  | 'memory'
  | 'prompts'
  | 'board'
  | 'repository'
  | 'sandbox'
  | 'deploy'
  | 'integrations'
  | 'preferences';

const keysOf = (tab: DraftTab, keys: Array<keyof ProjectSettings>) =>
  keys.map((key) => [key, tab] as const);

// The tab that edits each draft setting. Settings not listed here (live
// mutations such as SSH and publishing, read-only server fields) fall back to
// General so a differing draft always marks some tab.
const SETTING_TAB: ReadonlyMap<keyof ProjectSettings, DraftTab> = new Map([
  ...keysOf('general', [
    'mode',
    'isParent',
    'codeEnabled',
    'enabledModes',
    'privacyMode',
  ]),
  ...keysOf('agents', [
    'kanbanRuntimeSelection',
    'chatRuntimeSelection',
    'defaultMainAiUserId',
    'defaultInvitedAiUserIds',
    'defaultInvitedAiUserTeamIds',
    'allowAgentTaskCreation',
    'allowUrgentPush',
    'disabledToolsets',
    'disabledSkills',
    'kanbanTaskCostLimitUsd',
    'toolCallDisplay',
  ]),
  ...keysOf('memory', ['memorySourceProjects', 'disableObservations']),
  ...keysOf('prompts', [
    'chatModes',
    'chatModePrompts',
    'systemPrompt',
    'workerPrompt',
    'starterPrompts',
  ]),
  ...keysOf('board', [
    'stages',
    'stageVariantDefaults',
    'custom_values',
    'cardTemplate',
  ]),
  ...keysOf('repository', [
    'taskCheckoutMode',
    'autoPushAfterMerge',
    'taskMergeMode',
    'defaultBranch',
    'releaseBranch',
    'repositoryUrl',
    'issueImportEnabled',
    'issueWriteBack',
    'repositoryLocation',
    'repositoryRelativePath',
    'maxParallelWorktrees',
    'worktreeFiles',
  ]),
  ...keysOf('sandbox', [
    'defaultSandbox',
    'defaultSandboxService',
    'defaultSandboxInstance',
    'sandboxOwnership',
    'sharedWorkspaceHostLocation',
    'sharedWorkspaceContainerRoot',
    'webRootPath',
    'proxyHostnameAliases',
    'autoStartStack',
    'workspacePath',
    'workspaceRoots',
    'extraMounts',
  ]),
  ...keysOf('deploy', ['deployService', 'deployStage', 'gracefulDeploy']),
  ...keysOf('integrations', ['brainContainer', 'brainAuthToken']),
]);

export function settingTab(key: keyof ProjectSettings): DraftTab {
  return SETTING_TAB.get(key) ?? 'general';
}
