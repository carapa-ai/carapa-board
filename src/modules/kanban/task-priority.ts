/** Task `priority` is a Postgres integer: refuse out-of-range values instead of rounding. */
export const INT4_MIN = -2147483648;
export const INT4_MAX = 2147483647;
export const TASK_PRIORITY_ERROR = `priority must be an integer between ${INT4_MIN} and ${INT4_MAX}`;

export function isTaskPriority(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= INT4_MIN &&
    value <= INT4_MAX
  );
}
