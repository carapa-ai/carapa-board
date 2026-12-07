/**
 * The board-native `/compact` command: the server intercepts it (see
 * `parseCompactCommand`) and the composer's `/` autocomplete lists it from the
 * same definition. Add a future board command here so detection and suggestion
 * stay together.
 */
export const COMPACT_COMMAND = {
  name: 'compact',
  description:
    'Summarize this chat and continue in a fresh session; text after it is sent as the next message',
  type: 'command',
} as const;

const COMPACT_PATTERN = new RegExp(
  `^/${COMPACT_COMMAND.name}(?=\\s|$)([\\s\\S]*)$`,
  'i',
);

/**
 * Parse the chat `/compact` command. It is `/compact` alone or followed by
 * whitespace (case-insensitive), so `/compaction` is an ordinary message. The
 * trimmed text after the command is the follow-up message to send once the
 * compaction has finished; it is empty when there is none.
 */
export function parseCompactCommand(content: string): {
  isCompact: boolean;
  followUpText: string;
} {
  const match = COMPACT_PATTERN.exec(content);
  return { isCompact: !!match, followUpText: match?.[1]?.trim() ?? '' };
}
