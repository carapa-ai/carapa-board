/**
 * Helpers for classifying database errors before they reach an HTTP response.
 *
 * The data layer throws Drizzle's `DrizzleQueryError`, whose `message` is the
 * raw SQL plus its bind parameters (`Failed query: insert into ... params: ...`).
 * That text can carry secrets — password hashes among them — so routes must
 * never forward it to a client. The actionable driver error (SQLSTATE
 * `23505` for a unique violation) lives on `error.cause`, so the whole cause
 * chain is inspected before an error is classified.
 */

/** Maximum number of `cause` links inspected while classifying an error. */
const MAX_CAUSE_DEPTH = 5;

/**
 * True when the error, or any error in its `cause` chain, is a PostgreSQL
 * unique-constraint violation.
 */
export function isUniqueViolationError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth++) {
    if (!current || typeof current !== 'object') return false;
    const candidate = current as {
      code?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (candidate.code === '23505') return true;
    const message =
      typeof candidate.message === 'string' ? candidate.message : '';
    if (/duplicate key value violates unique constraint/i.test(message))
      return true;
    current = candidate.cause;
  }
  return false;
}

const QUERY_FAILED_PREFIX = 'Failed query:';
const MAX_DRIVER_MESSAGE_LENGTH = 300;

interface ErrorLink {
  code?: unknown;
  message?: unknown;
  query?: unknown;
  params?: unknown;
  cause?: unknown;
}

function isQueryErrorLink(link: ErrorLink): boolean {
  return (
    (typeof link.message === 'string' &&
      link.message.startsWith(QUERY_FAILED_PREFIX)) ||
    ('query' in link && 'params' in link)
  );
}

/**
 * Locate the driver error behind a failed query: the first link below the
 * Drizzle query error whose message is not itself the `Failed query:` text.
 * `undefined` when the chain holds no query error; the `driver` field is
 * `undefined` when it holds a query error without a usable driver error.
 */
function findDbErrorParts(
  error: unknown,
): { driver: { code?: string; message: string } | undefined } | undefined {
  let current: unknown = error;
  let queryErrorSeen = false;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth++) {
    if (!current || typeof current !== 'object') break;
    const link = current as ErrorLink;
    if (!queryErrorSeen) {
      queryErrorSeen = isQueryErrorLink(link);
    } else if (
      typeof link.message === 'string' &&
      !link.message.startsWith(QUERY_FAILED_PREFIX)
    ) {
      const firstLine = link.message
        .split('\n', 1)[0]
        .trim()
        .slice(0, MAX_DRIVER_MESSAGE_LENGTH);
      return {
        driver: {
          code: typeof link.code === 'string' ? link.code : undefined,
          message: firstLine,
        },
      };
    }
    current = link.cause;
  }
  return queryErrorSeen ? { driver: undefined } : undefined;
}

/**
 * Message safe to hand to an agent as a tool error. Database errors are reduced
 * to the Postgres reason (`Database error (<SQLSTATE>): <short message>`)
 * without the SQL, bind parameters or row-value `detail`; every other error
 * keeps its own message.
 */
export function toolErrorMessage(error: unknown): string {
  const parts = findDbErrorParts(error);
  if (!parts) return error instanceof Error ? error.message : String(error);
  const { driver } = parts;
  if (!driver?.message) {
    return 'Database error: the query failed (details in the board log).';
  }
  return `Database error${driver.code ? ` (${driver.code})` : ''}: ${driver.message}`;
}

/** Postgres code and reason of a database error, for server-side logging. */
export function dbErrorLogFields(error: unknown): {
  db_code?: string;
  db_message?: string;
} {
  const driver = findDbErrorParts(error)?.driver;
  if (!driver) return {};
  return {
    ...(driver.code ? { db_code: driver.code } : {}),
    ...(driver.message ? { db_message: driver.message } : {}),
  };
}
