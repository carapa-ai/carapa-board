/**
 * Lets a component outside the chat page (a third-party MCP App view's
 * `ui/message`) put text into the composer of the open conversation. The chat
 * page registers its inserter while mounted; nothing is ever sent from here.
 */
type ComposerInserter = (conversationId: string, text: string) => boolean;

let inserter: ComposerInserter | null = null;

/** Register the page's inserter; the returned function removes it again. */
export function registerComposerInserter(next: ComposerInserter): () => void {
  inserter = next;
  return () => {
    if (inserter === next) inserter = null;
  };
}

/**
 * Append `text` to the draft of `conversationId`'s composer (after a blank line
 * when it already has text) and focus it. False, with nothing changed, when
 * that conversation is not the open one.
 */
export function insertIntoComposer(
  conversationId: string,
  text: string,
): boolean {
  return inserter ? inserter(conversationId, text) : false;
}

/** The draft after `text` was added: a blank line separates it from existing text. */
export function appendToDraft(current: string, text: string): string {
  return current.trim() ? `${current}\n\n${text}` : text;
}
