import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearWorkspaceViewContext,
  publishWorkspaceViewContext,
  snapshotWorkspaceViewContext,
  type WorkspaceViewContextInput,
} from './workspace-view-context';

describe('workspace view context store', () => {
  beforeEach(() => {
    publishWorkspaceViewContext('mail', null);
  });

  it('keeps the host-assigned plugin identity over a plugin-supplied plugin key', () => {
    // A structurally compatible value may carry an extra `plugin` property;
    // the host's tab plugin must win.
    const supplied = {
      conversationId: 'conv-1',
      label: 'Other · INBOX',
      fields: { folder: 'INBOX' },
      plugin: 'gitnexus',
    } as WorkspaceViewContextInput & { plugin: string };
    publishWorkspaceViewContext('mail', supplied);
    expect(snapshotWorkspaceViewContext('conv-1')).toEqual({
      plugin: 'mail',
      fields: { folder: 'INBOX' },
    });
  });

  it('binds the snapshot to the publishing conversation', () => {
    publishWorkspaceViewContext('mail', {
      conversationId: 'conv-1',
      label: 'Mail · INBOX',
      fields: { folder: 'INBOX' },
    });
    expect(snapshotWorkspaceViewContext('conv-2')).toBeUndefined();
    expect(snapshotWorkspaceViewContext(null)).toBeUndefined();
    expect(snapshotWorkspaceViewContext('conv-1')?.plugin).toBe('mail');
  });

  it('clears only the publishing plugin on null', () => {
    publishWorkspaceViewContext('mail', {
      conversationId: 'conv-1',
      label: 'Mail · INBOX',
      fields: { folder: 'INBOX' },
    });
    publishWorkspaceViewContext('gitnexus', null);
    expect(snapshotWorkspaceViewContext('conv-1')?.plugin).toBe('mail');
    publishWorkspaceViewContext('mail', null);
    expect(snapshotWorkspaceViewContext('conv-1')).toBeUndefined();
  });

  it('drops the context on dismissal until the plugin publishes a changed view', () => {
    const view = {
      conversationId: 'conv-1',
      label: 'Mail · INBOX',
      fields: { folder: 'INBOX' },
    };
    publishWorkspaceViewContext('mail', view);
    clearWorkspaceViewContext();
    expect(snapshotWorkspaceViewContext('conv-1')).toBeUndefined();
    // Re-publishing the same view keeps the dismissal.
    publishWorkspaceViewContext('mail', view);
    expect(snapshotWorkspaceViewContext('conv-1')).toBeUndefined();
    // A changed view clears it.
    publishWorkspaceViewContext('mail', {
      ...view,
      label: 'Mail · INBOX · 2 selected',
      fields: { folder: 'INBOX', selectedCount: 2 },
    });
    expect(snapshotWorkspaceViewContext('conv-1')?.fields).toEqual({
      folder: 'INBOX',
      selectedCount: 2,
    });
  });
});
