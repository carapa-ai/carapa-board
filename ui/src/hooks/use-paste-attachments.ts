import { useState, useCallback } from 'react';
import { useStore } from '@/store';

export interface PendingAttachment {
  file: File;
  /** Local blob URL for thumbnail preview */
  previewUrl: string;
  /** Known duration for recorder-created audio, in seconds. */
  durationSeconds?: number;
}

const NO_ATTACHMENTS: PendingAttachment[] = [];

/**
 * Manages paste-to-attach behaviour.
 * Files are collected locally; actual upload happens at submit time.
 *
 * Without `composerKey` the files live in component state and are dropped with
 * the component. With a `composerKey` they live in the store under that key, so
 * they survive navigating away from the composer and back; whoever clears or
 * removes them revokes their blob URLs, and unmounting does not.
 */
export function usePasteAttachments(composerKey?: string) {
  const [localPending, setLocalPending] = useState<PendingAttachment[]>([]);
  const storedPending = useStore((s) =>
    composerKey ? s.pendingAttachmentsByComposerKey[composerKey] : undefined,
  );
  const pending = composerKey
    ? (storedPending ?? NO_ATTACHMENTS)
    : localPending;

  const addFiles = useCallback(
    (files: FileList | File[], durations?: Array<number | undefined>) => {
      if (composerKey) {
        useStore
          .getState()
          .addPendingAttachments(composerKey, Array.from(files), durations);
        return;
      }
      const incoming = Array.from(files).map((file, index) => ({
        file,
        previewUrl: URL.createObjectURL(file),
        durationSeconds: durations?.[index],
      }));
      setLocalPending((prev) => [...prev, ...incoming]);
    },
    [composerKey],
  );

  const removeAt = useCallback(
    (idx: number) => {
      if (composerKey) {
        useStore.getState().removePendingAttachment(composerKey, idx);
        return;
      }
      setLocalPending((prev) => {
        const removed = prev[idx];
        if (removed) URL.revokeObjectURL(removed.previewUrl);
        return prev.filter((_, i) => i !== idx);
      });
    },
    [composerKey],
  );

  const clear = useCallback(() => {
    if (composerKey) {
      useStore.getState().clearPendingAttachments(composerKey);
      return;
    }
    setLocalPending((prev) => {
      prev.forEach((a) => URL.revokeObjectURL(a.previewUrl));
      return [];
    });
  }, [composerKey]);

  /** Paste event handler — attach to onPaste of textarea / container */
  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      const files = Array.from(e.clipboardData.files);
      if (files.length > 0) {
        e.preventDefault();
        addFiles(files);
      }
    },
    [addFiles],
  );

  return { pending, addFiles, removeAt, clear, handlePaste };
}
