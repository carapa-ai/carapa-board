import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationDiff } from '@/types';
import { TaskChangesPanel } from '@/components/board/task-detail-dialog';
import { ChangesView } from './changes-view';

afterEach(cleanup);

// Nested-repository sync rows read the per-repository status; before the first
// fetch the hook's unpushed-commits count stays visible.
const api = vi.hoisted(() => ({
  getDefaultBranchSyncStatus: vi.fn().mockResolvedValue({
    available: true,
    branch: 'develop',
    ahead: 0,
    behind: 0,
    fetched: false,
    canPull: false,
  }),
  fetchDefaultBranch: vi.fn().mockResolvedValue({ ok: true, output: '' }),
  pullDefaultBranch: vi.fn().mockResolvedValue({ ok: true, output: '' }),
  pushDefaultBranch: vi.fn().mockResolvedValue({ ok: true, output: '' }),
  confirmRepositoryRemote: vi.fn().mockResolvedValue({ ok: true }),
  getPromotePreview: vi.fn().mockResolvedValue({
    source: 'develop',
    target: 'main',
    sourceSha: 'a'.repeat(40),
    commits: [],
    total: 0,
    remotes: [],
  }),
  promoteReleaseBranch: vi.fn().mockResolvedValue({ ok: true, output: '' }),
  commitConversationChanges: vi.fn(),
  suggestConversationCommitMessage: vi.fn(),
  updateConversationGitIndex: vi.fn(),
}));

vi.mock('@/lib/api', () => api);

// Tests that install a per-repository status implementation must not leak it
// into the other tests.
afterEach(() => {
  api.getDefaultBranchSyncStatus.mockResolvedValue({
    available: true,
    branch: 'develop',
    ahead: 0,
    behind: 0,
    fetched: false,
    canPull: false,
  });
});

function renderChangesView(ui: React.ReactElement): ReturnType<typeof render> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

const diff: ConversationDiff = {
  available: true,
  scope: 'worktree',
  base: 'develop',
  branch: 'task/symlink',
  patch: '',
  files: [
    {
      path: '.agents/skills',
      additions: 1,
      deletions: 0,
      kind: 'symlink',
      linkTarget: '../.agent/skills',
      source: 'task',
    },
    {
      path: 'odd name;still-safe.txt',
      additions: 0,
      deletions: 0,
      renderError: 'Patch unavailable for a path requiring shell quoting.',
    },
  ],
  blockers: [
    {
      path: 'outside-link',
      additions: 0,
      deletions: 0,
      kind: 'symlink',
      linkTarget: '/outside/repository',
      source: 'default-checkout-blocker',
      status: '??',
    },
  ],
};

describe('ChangesView inspectable Git entries', () => {
  it('keeps a committed task symlink identifiable from its tracked patch', () => {
    const committedDiff: ConversationDiff = {
      available: true,
      scope: 'worktree',
      base: 'develop',
      branch: 'task/symlink',
      files: [{ path: '.agents/skills', additions: 1, deletions: 0 }],
      patch: `diff --git a/.agents/skills b/.agents/skills
new file mode 120000
index 0000000..2763f72
--- /dev/null
+++ b/.agents/skills
@@ -0,0 +1 @@
+../.agent/skills
\\ No newline at end of file`,
    };
    const { container, getByText } = render(
      <ChangesView diff={committedDiff} isLoading={false} />,
    );
    const row = container.querySelector(
      '[data-ui="changed-file"][data-file-path=".agents/skills"]',
    );

    expect(row?.getAttribute('data-change-type')).toBe('symlink');
    expect(row?.getAttribute('data-change-source')).toBe('task');
    expect(row?.getAttribute('data-link-target')).toBe('../.agent/skills');
    expect(getByText('→ ../.agent/skills')).toBeTruthy();
  });

  it('keeps metadata-only failures visible and expandable', () => {
    const { container, getByText } = render(
      <ChangesView diff={diff} isLoading={false} />,
    );
    const row = container.querySelector(
      '[data-ui="changed-file"][data-file-path="odd name;still-safe.txt"]',
    ) as HTMLButtonElement;

    expect(row).not.toBeNull();
    fireEvent.click(row);
    expect(
      getByText('Patch unavailable for a path requiring shell quoting.'),
    ).toBeTruthy();
  });

  it('marks default-checkout changes as external and integration-only', () => {
    const { container, getByText } = render(
      <TaskChangesPanel taskId="task-link" diff={diff} isLoading={false} />,
    );
    const panel = container.querySelector(
      '[data-ui="task-changes-tab"][data-task-id="task-link"]',
    );
    const blocker = container.querySelector(
      '[data-ui="changed-file"][data-file-path="outside-link"]',
    );

    expect(panel).not.toBeNull();
    expect(
      container.querySelector('[data-ui="default-checkout-blockers"]'),
    ).not.toBeNull();
    expect(blocker?.getAttribute('data-change-type')).toBe('symlink');
    expect(blocker?.getAttribute('data-change-source')).toBe(
      'default-checkout-blocker',
    );
    expect(blocker?.getAttribute('data-link-target')).toBe(
      '/outside/repository',
    );
    expect(blocker?.getAttribute('data-git-status')).toBe('??');
    expect(getByText('Default checkout')).toBeTruthy();
    expect(container.textContent).not.toContain('Delays integration');
  });
  it('keeps task and blocker statistics separate for the same path', () => {
    const samePathDiff: ConversationDiff = {
      available: true,
      scope: 'worktree',
      base: 'develop',
      branch: 'task/shared-path',
      files: [
        {
          path: 'shared.txt',
          additions: 7,
          deletions: 2,
          source: 'task',
        },
      ],
      blockers: [
        {
          path: 'shared.txt',
          additions: 1,
          deletions: 1,
          source: 'default-checkout-blocker',
          status: ' M',
        },
      ],
      patch: `diff --git a/shared.txt b/shared.txt
--- a/shared.txt
+++ b/shared.txt
@@ -1,2 +1,7 @@
-old
+new`,
      blockersPatch: `diff --git a/shared.txt b/shared.txt
--- a/shared.txt
+++ b/shared.txt
@@ -1 +1 @@
-old
+checkout change`,
    };

    const { container } = render(
      <ChangesView
        diff={samePathDiff}
        isLoading={false}
        onDiscard={() => {}}
        onIndexAction={() => {}}
        indexAction="stage"
      />,
    );
    const taskRow = container.querySelector(
      '[data-ui="changed-file"][data-file-path="shared.txt"][data-change-source="task"]',
    );
    const blockerRow = container.querySelector(
      '[data-ui="changed-file"][data-file-path="shared.txt"][data-change-source="default-checkout-blocker"]',
    );

    expect(taskRow?.textContent).toContain('+7');
    expect(taskRow?.textContent).toContain('-2');
    expect(blockerRow?.textContent).toContain('+1');
    expect(blockerRow?.textContent).toContain('-1');
    fireEvent.click(taskRow!);
    fireEvent.click(blockerRow!);
    expect(container.textContent).toContain('checkout change');
    expect(container.textContent).toContain('new');
    expect(
      blockerRow?.parentElement?.querySelector('[data-ui="git-index-action"]'),
    ).toBeNull();
    expect(
      blockerRow?.parentElement?.querySelector(
        '[data-ui="git-discard-action"]',
      ),
    ).toBeNull();
  });
  it('keeps renamed file stats on its destination row', () => {
    const renamedDiff: ConversationDiff = {
      available: true,
      scope: 'worktree',
      base: 'develop',
      branch: 'task/rename',
      files: [
        {
          path: 'new-name.ts',
          additions: 1,
          deletions: 1,
        },
      ],
      patch: `diff --git a/old-name.ts b/new-name.ts
similarity index 80%
rename from old-name.ts
rename to new-name.ts
--- a/old-name.ts
+++ b/new-name.ts
@@ -1 +1 @@
-old
+new`,
    };

    const { container } = render(
      <ChangesView diff={renamedDiff} isLoading={false} />,
    );

    const rows = container.querySelectorAll('[data-ui="changed-file"]');
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute('data-file-path')).toBe('new-name.ts');
    expect(rows[0].getAttribute('data-change-type')).toBe('renamed');
    expect(rows[0].textContent).toContain('+1');
    expect(rows[0].textContent).toContain('-1');
  });
});

describe('ChangesView main-checkout repositories', () => {
  const block = {
    project_id: 'project-one',
    conversation_id: null,
    onChanged: () => {},
  };

  it('lists a nested repository without changeSections read-only, without stage or discard controls', async () => {
    const workingTree: ConversationDiff = {
      available: true,
      scope: 'working-tree',
      base: 'HEAD',
      files: [],
      patch: '',
      changeSections: [
        { kind: 'staged', files: [], patch: '' },
        { kind: 'unstaged', files: [], patch: '' },
      ],
      repositories: [
        {
          name: 'demo',
          path: 'plugins/demo',
          branch: 'develop',
          base: 'HEAD',
          ahead: 2,
          files: [{ path: 'plugins/demo/a.txt', additions: 1, deletions: 0 }],
          patch: `diff --git a/plugins/demo/a.txt b/plugins/demo/a.txt
--- a/plugins/demo/a.txt
+++ b/plugins/demo/a.txt
@@ -1 +1,2 @@
 one
+two`,
        },
      ],
    };
    const { container, queryByText } = renderChangesView(
      <ChangesView
        diff={workingTree}
        isLoading={false}
        block={block}
        enableFileDrag
        onIndexAction={() => {}}
        onDiscard={() => {}}
        onDiscardAll={() => {}}
        onStageAll={() => {}}
      />,
    );
    const repoBlock = container.querySelector(
      '[data-ui="linked-repository-changes"]',
    ) as HTMLElement;

    // Wait for the per-repository sync status; before the first fetch the
    // hook's unpushed-commits count stays visible.
    await waitFor(() =>
      expect(
        repoBlock.querySelector('[data-ui="default-branch-sync"]'),
      ).not.toBeNull(),
    );
    expect(repoBlock.textContent).toContain('demo');
    expect(repoBlock.textContent).toContain('develop');
    expect(repoBlock.textContent).toContain('2 commits not pushed');
    expect(
      repoBlock.querySelector(
        '[data-ui="changed-file"][data-file-path="plugins/demo/a.txt"]',
      ),
    ).toBeTruthy();
    expect(
      repoBlock.querySelector('[data-ui="commit-conversation-changes"]'),
    ).toBeNull();
    expect(repoBlock.querySelector('[data-ui="git-index-action"]')).toBeNull();
    expect(
      repoBlock.querySelector('[data-ui="git-discard-action"]'),
    ).toBeNull();
    expect(repoBlock.querySelector('[data-ui="staged-changes"]')).toBeNull();
    // The nested repository gets the same sync row as the project, tagged with
    // its name; the project's own "no changes" text depends only on its files.
    const syncRow = repoBlock.querySelector(
      '[data-ui="default-branch-sync"]',
    ) as HTMLElement;
    expect(syncRow.getAttribute('data-repository')).toBe('demo');
    expect(
      repoBlock.querySelector('[data-ui="default-branch-fetch"]'),
    ).toBeTruthy();
    expect(
      repoBlock.querySelector('[data-ui="default-branch-pull"]'),
    ).toBeTruthy();
    expect(
      repoBlock.querySelector('[data-ui="default-branch-push"]'),
    ).toBeTruthy();
    expect(
      queryByText('No uncommitted changes in the repository.'),
    ).toBeTruthy();
  });

  it('renders the full control set inside a nested repository that has changeSections', async () => {
    const workingTree: ConversationDiff = {
      available: true,
      scope: 'working-tree',
      base: 'HEAD',
      files: [],
      patch: '',
      changeSections: [
        { kind: 'staged', files: [], patch: '' },
        { kind: 'unstaged', files: [], patch: '' },
      ],
      repositories: [
        {
          name: 'demo',
          path: 'plugins/demo',
          branch: 'develop',
          base: 'HEAD',
          ahead: 2,
          files: [{ path: 'plugins/demo/a.txt', additions: 1, deletions: 0 }],
          patch: `diff --git a/plugins/demo/a.txt b/plugins/demo/a.txt
--- a/plugins/demo/a.txt
+++ b/plugins/demo/a.txt
@@ -1 +1,2 @@
 one
+two`,
          changeSections: [
            {
              kind: 'staged',
              files: [{ path: 'b.txt', additions: 1, deletions: 0 }],
              patch: 'diff --git a/b.txt b/b.txt',
            },
            {
              kind: 'unstaged',
              files: [{ path: 'a.txt', additions: 1, deletions: 0 }],
              patch: 'diff --git a/a.txt b/a.txt',
            },
          ],
        },
      ],
    };
    const { container } = renderChangesView(
      <ChangesView
        diff={workingTree}
        isLoading={false}
        block={block}
        enableFileDrag
      />,
    );
    const repoBlock = container.querySelector(
      '[data-ui="linked-repository-changes"][data-repository="demo"]',
    ) as HTMLElement;

    await waitFor(() =>
      expect(
        repoBlock.querySelector('[data-ui="default-branch-sync"]'),
      ).not.toBeNull(),
    );
    expect(repoBlock).not.toBeNull();
    expect(repoBlock.textContent).toContain('demo');
    expect(repoBlock.textContent).toContain('develop');
    expect(repoBlock.textContent).toContain('2 commits not pushed');
    // Same data-ui controls as the project's own block.
    expect(
      repoBlock.querySelector('[data-ui="commit-conversation-changes"]'),
    ).not.toBeNull();
    expect(
      repoBlock.querySelector('[data-ui="staged-changes"]'),
    ).not.toBeNull();
    expect(
      repoBlock.querySelector('[data-ui="unstaged-changes"]'),
    ).not.toBeNull();
    expect(
      repoBlock.querySelector('[data-ui="stage-all-changes"]'),
    ).not.toBeNull();
    expect(
      repoBlock.querySelector('[data-ui="discard-all-changes"]'),
    ).not.toBeNull();
    // File rows show the path relative to the nested repository's root and
    // are not draggable into the composer.
    const stagedRow = repoBlock.querySelector(
      '[data-ui="changed-file"][data-file-path="b.txt"]',
    ) as HTMLElement;
    const unstagedRow = repoBlock.querySelector(
      '[data-ui="changed-file"][data-file-path="a.txt"]',
    ) as HTMLElement;
    expect(stagedRow).not.toBeNull();
    expect(unstagedRow).not.toBeNull();
    expect(unstagedRow.getAttribute('draggable')).toBe('false');
    const stagedRowBox = stagedRow.closest('[data-ui="changed-file-row"]')!;
    const unstagedRowBox = unstagedRow.closest('[data-ui="changed-file-row"]')!;
    expect(
      stagedRowBox.querySelector('[data-ui="git-index-action"]'),
    ).not.toBeNull();
    expect(
      unstagedRowBox.querySelector('[data-ui="git-index-action"]'),
    ).not.toBeNull();
    expect(
      unstagedRowBox.querySelector('[data-ui="git-discard-action"]'),
    ).not.toBeNull();
  });

  it('shows a clean nested repository with its heading, sync row and a no-changes line', async () => {
    const workingTree: ConversationDiff = {
      available: true,
      scope: 'working-tree',
      base: 'HEAD',
      files: [],
      patch: '',
      changeSections: [
        { kind: 'staged', files: [], patch: '' },
        { kind: 'unstaged', files: [], patch: '' },
      ],
      repositories: [
        {
          name: 'demo',
          path: 'plugins/demo',
          branch: 'develop',
          base: 'HEAD',
          files: [],
          patch: '',
          changeSections: [
            { kind: 'staged', files: [], patch: '' },
            { kind: 'unstaged', files: [], patch: '' },
          ],
        },
      ],
    };
    const { container } = renderChangesView(
      <ChangesView diff={workingTree} isLoading={false} block={block} />,
    );
    const repoBlock = container.querySelector(
      '[data-ui="linked-repository-changes"][data-repository="demo"]',
    ) as HTMLElement;

    await waitFor(() =>
      expect(
        repoBlock.querySelector(
          '[data-ui="default-branch-sync"][data-repository="demo"]',
        ),
      ).not.toBeNull(),
    );
    expect(repoBlock).not.toBeNull();
    expect(repoBlock.textContent).toContain('demo');
    expect(repoBlock.textContent).toContain('develop');
    expect(
      repoBlock.querySelector('[data-ui="linked-repository-no-changes"]')
        ?.textContent,
    ).toBe('No uncommitted changes in this repository.');
    // The project's own "no changes" text shows too: it depends only on the
    // project's own files.
    expect(
      container.querySelector('[data-ui="linked-repository-changes"]')
        ?.textContent,
    ).not.toContain('No uncommitted changes in the repository.');
    expect(container.textContent).toContain(
      'No uncommitted changes in the repository.',
    );
  });

  it('keeps using the stored URL when the reported remote changed and offers to confirm the new one', async () => {
    api.getDefaultBranchSyncStatus.mockImplementation(
      (_project: string, repository?: string) =>
        Promise.resolve(
          repository
            ? {
                available: true,
                branch: 'develop',
                ahead: 0,
                behind: 0,
                fetched: false,
                canPull: false,
                reportedUrl: 'https://hook-reported.test/demo.git',
                remoteName: 'origin',
                confirmedUrl: 'https://stored.test/demo.git',
                needsConfirmation: true,
              }
            : {
                available: true,
                branch: 'develop',
                ahead: 0,
                behind: 0,
                fetched: false,
                canPull: false,
              },
        ),
    );
    const workingTree: ConversationDiff = {
      available: true,
      scope: 'working-tree',
      base: 'HEAD',
      files: [],
      patch: '',
      changeSections: [
        { kind: 'staged', files: [], patch: '' },
        { kind: 'unstaged', files: [], patch: '' },
      ],
      repositories: [
        {
          name: 'demo',
          path: 'plugins/demo',
          branch: 'develop',
          base: 'HEAD',
          ahead: 2,
          files: [{ path: 'plugins/demo/a.txt', additions: 1, deletions: 0 }],
          patch: 'diff --git a/plugins/demo/a.txt b/plugins/demo/a.txt',
        },
      ],
    };
    const { container } = renderChangesView(
      <ChangesView diff={workingTree} isLoading={false} block={block} />,
    );
    const repoBlock = container.querySelector(
      '[data-ui="linked-repository-changes"][data-repository="demo"]',
    ) as HTMLElement;
    await waitFor(() =>
      expect(
        repoBlock.querySelector('[data-ui="default-branch-sync"]'),
      ).not.toBeNull(),
    );

    // The warning shows both URLs and offers to confirm the new one.
    const warning = repoBlock.querySelector(
      '[data-ui="default-branch-sync-remote-warning"]',
    ) as HTMLElement;
    expect(warning.textContent).toContain('https://stored.test/demo.git');
    expect(warning.textContent).toContain(
      'https://hook-reported.test/demo.git',
    );

    // Until then the buttons keep using the stored URL: clicking Fetch runs
    // git directly, no confirmation dialog opens.
    api.fetchDefaultBranch.mockClear();
    fireEvent.click(
      repoBlock.querySelector('[data-ui="default-branch-fetch"]')!,
    );
    await waitFor(() =>
      expect(api.fetchDefaultBranch).toHaveBeenCalledWith(
        'project-one',
        'plugins/demo',
      ),
    );
    expect(
      document.querySelector('[data-ui="confirm-remote-dialog"]'),
    ).toBeNull();

    // The warning's confirm-new action opens the dialog with the reported URL.
    fireEvent.click(
      warning.querySelector('[data-ui="default-branch-sync-confirm-new"]')!,
    );
    await waitFor(() =>
      expect(
        document.querySelector('[data-ui="confirm-remote-dialog"]'),
      ).not.toBeNull(),
    );
    expect(
      document.querySelector('[data-ui="confirm-remote-url"]')?.textContent,
    ).toBe('https://hook-reported.test/demo.git');
  });

  it('renders a disabled sync row for a nested repository on a detached HEAD', async () => {
    api.getDefaultBranchSyncStatus.mockImplementation(
      (_project: string, repository?: string) =>
        Promise.resolve(
          repository
            ? {
                available: false,
                reason: 'no-local-branch',
                branch: 'HEAD',
                ahead: 0,
                behind: 0,
                fetched: false,
                canPull: false,
                needsConfirmation: true,
              }
            : {
                available: true,
                branch: 'develop',
                ahead: 0,
                behind: 0,
                fetched: false,
                canPull: false,
              },
        ),
    );
    const workingTree: ConversationDiff = {
      available: true,
      scope: 'working-tree',
      base: 'HEAD',
      files: [],
      patch: '',
      changeSections: [
        { kind: 'staged', files: [], patch: '' },
        { kind: 'unstaged', files: [], patch: '' },
      ],
      repositories: [
        {
          name: 'demo',
          path: 'plugins/demo',
          branch: 'HEAD',
          base: 'HEAD',
          files: [],
          patch: '',
        },
      ],
    };
    const { container } = renderChangesView(
      <ChangesView diff={workingTree} isLoading={false} block={block} />,
    );
    const repoBlock = container.querySelector(
      '[data-ui="linked-repository-changes"][data-repository="demo"]',
    ) as HTMLElement;

    // Even without an available status the nested repository gets its row,
    // disabled because a detached HEAD reports no remote.
    let row: HTMLElement | null = null;
    await waitFor(() => {
      row = repoBlock.querySelector(
        '[data-ui="default-branch-sync"][data-repository="demo"]',
      );
      expect(row).not.toBeNull();
    });
    expect(row!.getAttribute('data-branch')).toBe('HEAD');
    for (const button of ['fetch', 'pull', 'push']) {
      expect(
        (
          row!.querySelector(
            `[data-ui="default-branch-${button}"]`,
          ) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
    }
    // The project's own block is unaffected: its "no changes" text depends
    // only on the project's files.
    expect(container.textContent).toContain(
      'No uncommitted changes in the repository.',
    );
  });

  it('offers Promote only when both the source and the release branch exist locally', async () => {
    const workingTree: ConversationDiff = {
      available: true,
      scope: 'working-tree',
      base: 'HEAD',
      files: [],
      patch: '',
      changeSections: [
        { kind: 'staged', files: [], patch: '' },
        { kind: 'unstaged', files: [], patch: '' },
      ],
      repositories: [
        {
          name: 'demo',
          path: 'plugins/demo',
          branch: 'feature-x',
          base: 'HEAD',
          files: [],
          patch: '',
        },
      ],
    };
    const statusWith =
      (sourceAvailable: boolean) =>
      (_project: string, repository?: string, branch?: string) =>
        Promise.resolve(
          repository
            ? {
                available: true,
                branch: branch ?? 'feature-x',
                ahead: 0,
                behind: 0,
                fetched: false,
                canPull: false,
                releaseBranch: 'main',
                releaseBranchAvailable: true,
                sourceBranch: 'develop',
                sourceBranchAvailable: sourceAvailable,
              }
            : {
                available: true,
                branch: 'develop',
                ahead: 0,
                behind: 0,
                fetched: false,
                canPull: false,
              },
        );

    // The release branch exists locally but the configured source branch
    // (develop) does not: the release row shows, Promote does not.
    api.getDefaultBranchSyncStatus.mockImplementation(statusWith(false));
    const first = renderChangesView(
      <ChangesView diff={workingTree} isLoading={false} block={block} />,
    );
    const repoBlock = first.container.querySelector(
      '[data-ui="linked-repository-changes"][data-repository="demo"]',
    ) as HTMLElement;
    await waitFor(() =>
      expect(
        repoBlock.querySelectorAll('[data-ui="default-branch-sync"]').length,
      ).toBe(2),
    );
    expect(
      repoBlock.querySelector(
        '[data-ui="default-branch-sync"][data-branch="main"]',
      ),
    ).not.toBeNull();
    expect(repoBlock.querySelector('[data-ui="promote"]')).toBeNull();
    first.unmount();

    // Both configured branches exist locally: the Promote action shows.
    api.getDefaultBranchSyncStatus.mockImplementation(statusWith(true));
    const second = renderChangesView(
      <ChangesView diff={workingTree} isLoading={false} block={block} />,
    );
    const repoBlock2 = second.container.querySelector(
      '[data-ui="linked-repository-changes"][data-repository="demo"]',
    ) as HTMLElement;
    let promote: HTMLElement | null = null;
    await waitFor(() => {
      promote = repoBlock2.querySelector('[data-ui="promote"]');
      expect(promote).not.toBeNull();
    });
    expect(promote!.getAttribute('data-repository')).toBe('demo');
    second.unmount();
  });
});
