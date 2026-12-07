import { createContext, useSyncExternalStore } from 'react';
import type { WorkspaceViewContext, WorkspaceViewContextFields } from '@/types';

/** What a plugin workspace tab passes to `usePublishWorkspaceViewContext`. */
export interface WorkspaceViewContextInput {
  conversationId: string | null;
  /** Composer chip text only; never sent to the server. */
  label: string;
  fields: WorkspaceViewContextFields;
}

export interface PublishedWorkspaceViewContext extends WorkspaceViewContextInput {
  plugin: string;
}

/**
 * Provided by the host around each plugin workspace tab: the plugin name is
 * the tab's plugin (never trusted from the plugin) plus the conversation the
 * pane's composer belongs to.
 */
export const WorkspaceViewHostContext = createContext<{
  plugin: string;
  conversationId: string | null;
} | null>(null);

let current: PublishedWorkspaceViewContext | null = null;
// Serialization of the publication the user dismissed with the chip's ✕; a
// changed view from the plugin clears the dismissal.
let dismissed: string | null = null;
const listeners = new Set<() => void>();

function serialize(value: PublishedWorkspaceViewContext | null): string | null {
  return value
    ? JSON.stringify([
        value.plugin,
        value.conversationId,
        value.label,
        value.fields,
      ])
    : null;
}

function notify(): void {
  for (const listener of listeners) listener();
}

/** The published context, or null when dismissed with the chip's ✕. */
function effective(): PublishedWorkspaceViewContext | null {
  if (!current) return null;
  if (dismissed !== null && dismissed === serialize(current)) return null;
  return current;
}

/**
 * Publishes what a plugin's workspace tab currently shows. `value === null`
 * clears only this plugin's publication, so an inactive tab never clobbers
 * the active tab's context.
 */
export function publishWorkspaceViewContext(
  plugin: string,
  value: WorkspaceViewContextInput | null,
): void {
  if (value === null) {
    if (current?.plugin === plugin) {
      current = null;
      dismissed = null;
      notify();
    }
    return;
  }
  // Host identity last: an extra `plugin` key in the supplied value must not
  // override the tab's plugin.
  const next: PublishedWorkspaceViewContext = { ...value, plugin };
  // A re-publication of the same view keeps a dismissal from the chip's ✕.
  if (serialize(next) === serialize(current)) return;
  current = next;
  dismissed = null;
  notify();
}

/** The chip's ✕: drops the context from the next message until the view changes. */
export function clearWorkspaceViewContext(): void {
  if (!current) return;
  dismissed = serialize(current);
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): PublishedWorkspaceViewContext | null {
  return effective();
}

/** The published context as external state, for the composer's chip. */
export function useWorkspaceViewContextSnapshot(): PublishedWorkspaceViewContext | null {
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** The context the next message from this conversation carries, if any. */
export function snapshotWorkspaceViewContext(
  conversationId: string | null,
): WorkspaceViewContext | undefined {
  const published = effective();
  if (!published || published.conversationId !== conversationId)
    return undefined;
  return {
    plugin: published.plugin,
    fields: structuredClone(published.fields),
  };
}
