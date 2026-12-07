/**
 * The id of the code-host account behind a project's token, kept for the life
 * of the process (`whoami` is asked once per account). Board changes to
 * provider accounts and project integrations drop it, so a replaced account
 * is asked again. Each drop starts a new generation: a check that began in an
 * earlier one may have used the previous account, so it stores nothing and
 * its comments are read again on the next tick.
 */
const tokenOwners = new Map<string, string>();
let generation = 0;

export const getTokenOwner = (key: string): string | undefined =>
  tokenOwners.get(key);

/** The current generation; compare it again after the awaited host calls. */
export const tokenOwnerGeneration = (): number => generation;

/** Remember an owner unless the cache was dropped since `startedIn`. */
export const setTokenOwner = (
  key: string,
  id: string,
  startedIn: number,
): void => {
  if (startedIn === generation) tokenOwners.set(key, id);
};

/** Forget every known token owner and invalidate lookups still in flight. */
export const forgetTokenOwners = (): void => {
  tokenOwners.clear();
  generation += 1;
};
