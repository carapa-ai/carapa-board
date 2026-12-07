/** A user's opt-in window in which phone/web pushes are held back. */
export interface QuietHours {
  /** Local "HH:MM" at which the window opens (inclusive). */
  start: string;
  /** Local "HH:MM" at which the window closes (exclusive); may be before `start`. */
  end: string;
  /** IANA time zone the window is read in. */
  timeZone: string;
  /** Whether a push honoured as urgent may break through the window. */
  allowUrgent: boolean;
}

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

function minutesOfDay(clock: string): number {
  const match = CLOCK.exec(clock)!;
  return Number(match[1]) * 60 + Number(match[2]);
}

function isKnownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Validate a client-supplied setting; `value` is the normalized window. */
export function parseQuietHours(
  raw: unknown,
): { value: QuietHours } | { error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { error: 'quietHours must be an object or null' };
  const { start, end, timeZone, allowUrgent } = raw as Record<string, unknown>;
  if (typeof start !== 'string' || !CLOCK.test(start))
    return { error: 'quietHours.start must be HH:MM' };
  if (typeof end !== 'string' || !CLOCK.test(end))
    return { error: 'quietHours.end must be HH:MM' };
  if (start === end) return { error: 'quietHours.start must differ from end' };
  if (typeof timeZone !== 'string' || !isKnownTimeZone(timeZone))
    return { error: 'quietHours.timeZone must be a known IANA time zone' };
  if (allowUrgent !== undefined && typeof allowUrgent !== 'boolean')
    return { error: 'quietHours.allowUrgent must be a boolean' };
  return { value: { start, end, timeZone, allowUrgent: allowUrgent ?? true } };
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function localParts(timeZone: string, at: number): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(at));
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

/** Offset of `timeZone` from UTC at the instant `at`, in ms. */
function zoneOffsetMs(timeZone: string, at: number): number {
  const p = localParts(timeZone, at);
  return (
    Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
    Math.floor(at / 1000) * 1000
  );
}

/** The instant at which the zone's wall clock reads the given local time. */
function zonedWallTimeToUtc(
  timeZone: string,
  year: number,
  month: number,
  day: number,
  minutes: number,
): number {
  const wall = Date.UTC(year, month - 1, day, 0, minutes);
  // The offset at the guess may differ from the one at the result across a DST
  // change, so settle once more. Inside a DST gap this can be up to 1 h off.
  const first = wall - zoneOffsetMs(timeZone, wall);
  return wall - zoneOffsetMs(timeZone, first);
}

/**
 * When `now` falls inside the window, the instant it next closes; otherwise
 * null. The window covers `start` up to, not including, `end`.
 */
export function quietWindowEnd(quietHours: QuietHours, now: Date): Date | null {
  const start = minutesOfDay(quietHours.start);
  const end = minutesOfDay(quietHours.end);
  const local = localParts(quietHours.timeZone, now.getTime());
  const minute = local.hour * 60 + local.minute;
  const inside =
    start < end
      ? minute >= start && minute < end
      : minute >= start || minute < end;
  if (!inside) return null;
  // A window that crosses midnight and is read before midnight ends tomorrow.
  const endsTomorrow = end <= minute;
  const day = new Date(Date.UTC(local.year, local.month - 1, local.day));
  if (endsTomorrow) day.setUTCDate(day.getUTCDate() + 1);
  return new Date(
    zonedWallTimeToUtc(
      quietHours.timeZone,
      day.getUTCFullYear(),
      day.getUTCMonth() + 1,
      day.getUTCDate(),
      end,
    ),
  );
}
