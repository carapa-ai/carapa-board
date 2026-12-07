import i18next from 'i18next';
import type { ScheduledTask } from '@/types';

const INTERVAL_PARTS = [
  { label: 'day', milliseconds: 86_400_000 },
  { label: 'hour', milliseconds: 3_600_000 },
  { label: 'minute', milliseconds: 60_000 },
  { label: 'second', milliseconds: 1_000 },
] as const;

function pluralize(value: number, unit: string): string {
  return i18next.t(`board-automations:scheduled.cadence.${unit}`, {
    count: value,
  });
}

function formatIntervalMilliseconds(scheduleValue: string): string {
  const milliseconds = Number(scheduleValue);
  if (!Number.isSafeInteger(milliseconds) || milliseconds <= 0) {
    return scheduleValue;
  }

  let remaining = milliseconds;
  const parts: string[] = [];
  for (const { label, milliseconds: unitMilliseconds } of INTERVAL_PARTS) {
    const value = Math.floor(remaining / unitMilliseconds);
    if (value === 0) continue;
    parts.push(pluralize(value, label));
    remaining %= unitMilliseconds;
  }

  if (remaining > 0 || parts.length === 0) {
    parts.push(pluralize(remaining, 'millisecond'));
  }
  return parts.join(' ');
}

export function formatScheduledTaskCadence(
  task: Pick<ScheduledTask, 'scheduleType' | 'scheduleValue'>,
): string {
  const { scheduleType, scheduleValue } = task;
  if (scheduleType === 'interval') {
    return i18next.t('board-automations:scheduled.cadence.every', {
      interval: formatIntervalMilliseconds(scheduleValue),
    });
  }
  if (scheduleType === 'once') {
    return i18next.t('board-automations:scheduled.cadence.once', {
      value: scheduleValue,
    });
  }
  return i18next.t('board-automations:scheduled.cadence.cron', {
    value: scheduleValue,
  });
}
