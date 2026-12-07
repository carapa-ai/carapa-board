/** The request id of the question form (askuserquestion block) in an assistant message. */
export function codexQuestionRequestId(content: string): string | null {
  const match = content.match(/```askuserquestion\s*\n(\{[^\n]*\})\s*\n```/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]) as { codexRequestId?: unknown };
    return typeof parsed.codexRequestId === 'string'
      ? parsed.codexRequestId
      : null;
  } catch {
    return null;
  }
}
