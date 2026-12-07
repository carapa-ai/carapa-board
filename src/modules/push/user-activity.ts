/** A user counts as active for this long after their last write request. */
export const USER_ACTIVE_WINDOW_MS = 15 * 60 * 1000;

// In memory only: after a restart nobody is active until their next request.
const lastWriteAt = new Map<string, number>();

/** Record a non-GET/HEAD/OPTIONS request made with a user credential. */
export function recordUserWrite(userId: string, now = Date.now()): void {
  lastWriteAt.set(userId, now);
}

export function hasRecentUserWrite(userId: string, now = Date.now()): boolean {
  const at = lastWriteAt.get(userId);
  if (at === undefined) return false;
  if (now - at < USER_ACTIVE_WINDOW_MS) return true;
  lastWriteAt.delete(userId);
  return false;
}
