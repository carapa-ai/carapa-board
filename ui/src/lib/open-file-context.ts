import { useSyncExternalStore } from 'react';
import type { OpenFileContext } from '@/types';

export interface PublishedOpenFileContext {
  key: string;
  conversationId: string | null;
  context: OpenFileContext;
}

let current: PublishedOpenFileContext | null = null;
const listeners = new Set<() => void>();
let selectedElementClearer: { key: string; clear: () => void } | null = null;
let draftSaver: { key: string; save: () => Promise<boolean> } | null = null;
let contextBinder: { key: string; bind: () => void } | null = null;
// The conversation whose last sent message carried the file, per context key;
// null until a first message creates the conversation.
const agentConversations = new Map<string, string | null>();

// Counts publications (not patches). The pane republishes a bare context when
// its tab or conversation changes; editors re-apply their own state on a bump.
let publishEpoch = 0;

function setCurrent(value: PublishedOpenFileContext | null): void {
  current = value;
  for (const listener of listeners) listener();
}

export function publishOpenFileContext(
  value: PublishedOpenFileContext | null,
): void {
  publishEpoch += 1;
  setCurrent(value);
}

function subscribeOpenFileContext(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The published context as external state, for the composer's chip. */
export function useOpenFileContextSnapshot(): PublishedOpenFileContext | null {
  return useSyncExternalStore(subscribeOpenFileContext, getOpenFileContext);
}

/** Changes whenever the pane (re)publishes; see {@link publishEpoch}. */
export function usePublishEpoch(): number {
  return useSyncExternalStore(subscribeOpenFileContext, () => publishEpoch);
}

/** The Visual editor registers how to clear its selection; returns the undo. */
export function registerSelectedElementClearer(
  key: string,
  clear: () => void,
): () => void {
  const entry = { key, clear };
  selectedElementClearer = entry;
  return () => {
    if (selectedElementClearer === entry) selectedElementClearer = null;
  };
}

/**
 * The editor registers its Save (merge and retry included), which resolves
 * true once nothing of the draft is left unsaved; returns the undo.
 */
export function registerOpenFileDraftSaver(
  key: string,
  save: () => Promise<boolean>,
): () => void {
  const entry = { key, save };
  draftSaver = entry;
  return () => {
    if (draftSaver === entry) draftSaver = null;
  };
}

/**
 * The pane registers how to bind the open file's tab to the active
 * conversation; returns the undo.
 */
export function registerOpenFileContextBinder(
  key: string,
  bind: () => void,
): () => void {
  const entry = { key, bind };
  contextBinder = entry;
  return () => {
    if (contextBinder === entry) contextBinder = null;
  };
}

/**
 * The user worked on the file of this key (selected an element, edited, moved
 * the caret, saved, switched mode): its context follows the active
 * conversation. A file that is merely left open never calls this.
 */
export function bindOpenFileContext(key: string): void {
  // Published for the active conversation already: nothing to move.
  if (current?.key === key) return;
  if (contextBinder?.key === key) contextBinder.bind();
}

/** Whether the file the next message from this conversation carries has an unsaved draft in the editor. */
export function hasUnsavedOpenFileDraft(
  conversationId: string | null,
): boolean {
  return (
    !!current &&
    current.conversationId === conversationId &&
    !!current.context.unsavedChanges &&
    draftSaver?.key === current.key
  );
}

/** Saves that draft; resolves false when it could not be saved. */
export function saveOpenFileDraft(): Promise<boolean> {
  return draftSaver ? draftSaver.save() : Promise.resolve(true);
}

/** Notes that the message just sent carried the file of this context key. */
export function recordOpenFileSent(
  key: string,
  conversationId: string | null,
): void {
  agentConversations.set(key, conversationId);
  for (const listener of listeners) listener();
}

/** A conversation created for a first message takes over its recorded files. */
export function promoteOpenFileSent(conversationId: string): void {
  let changed = false;
  for (const [key, id] of agentConversations) {
    if (id !== null) continue;
    agentConversations.set(key, conversationId);
    changed = true;
  }
  if (changed) for (const listener of listeners) listener();
}

/** The conversation whose agent may be working on the file of this key. */
export function useOpenFileAgentConversation(key: string): string | null {
  return useSyncExternalStore(
    subscribeOpenFileContext,
    () => agentConversations.get(key) ?? null,
  );
}

export function clearPublishedSelectedElement(key: string): void {
  if (selectedElementClearer?.key === key) selectedElementClearer.clear();
}

export function getOpenFileContext(): PublishedOpenFileContext | null {
  return current;
}

export function snapshotOpenFileContext(
  conversationId: string | null,
): OpenFileContext | undefined {
  if (!current || current.conversationId !== conversationId) return undefined;
  return structuredClone(current.context);
}

export function updateOpenFileContext(
  key: string,
  patch: Partial<OpenFileContext>,
): void {
  if (!current || current.key !== key) return;
  const context = { ...current.context, ...patch };
  // A selected element is only meaningful with its source range.
  if (!context.selection) delete context.selectedElement;
  setCurrent({ key, conversationId: current.conversationId, context });
}
