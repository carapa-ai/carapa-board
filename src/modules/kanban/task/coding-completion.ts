/**
 * The completion signal of a coding (active-stage) run. An agent may end a
 * turn while a long command runs in the background and expects to be woken
 * when it exits, so a finished turn alone never means the work is done. The
 * agent marks its final report with this exact standalone line instead.
 */
export const CODING_COMPLETION_LINE = 'TASK COMPLETE';

const CODING_COMPLETION_LINE_RE = new RegExp(
  `^[ \\t]*${CODING_COMPLETION_LINE}[ \\t]*$`,
  'm',
);

/**
 * Whether assistant text holds the completion line on a line of its own.
 * Callers pass assistant text only, never tool requests or results.
 */
export function hasCodingCompletionLine(assistantText: string): boolean {
  return CODING_COMPLETION_LINE_RE.test(assistantText.replace(/\r/g, ''));
}

/** Board-owned instructions appended to a coding run's system prompt. */
export function buildCodingCompletionPrompt(): string {
  return [
    '',
    '',
    '## Finishing the run',
    '',
    'Never start a polling or watcher command (such as a `sleep` loop or `until grep ...`) to wait for another command: a background command already notifies you when it exits.',
    'Before your final report, stop every background task you started that is still running.',
    `End your final report, and only that report, with this exact line on its own: ${CODING_COMPLETION_LINE}`,
    `Never write that line in any other message, including when you end a turn to wait for a background command; the board stops the run's remaining background tasks once it sees the line.`,
  ].join('\n');
}
