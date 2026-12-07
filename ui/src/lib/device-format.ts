import i18next from 'i18next';
import { uiLocale } from '@/lib/i18n';

export function formatRelativeDate(iso: string): string {
  const locale = uiLocale();
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return i18next.t('time:justNow');
  // Compact: English reads "5m ago"; other locales' narrow forms can lose the
  // "ago" wording (ro: "-5 m"), so they use the short style.
  const format = new Intl.RelativeTimeFormat(locale, {
    style: locale.startsWith('en') ? 'narrow' : 'short',
  });
  if (mins < 60) return format.format(-mins, 'minute');
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return format.format(-hrs, 'hour');
  const days = Math.floor(hrs / 24);
  if (days < 30) return format.format(-days, 'day');
  return new Date(iso).toLocaleDateString(locale);
}

export function shortenDeviceId(id: string): string {
  return id.length > 24 ? `${id.slice(0, 10)}…${id.slice(-6)}` : id;
}

export function deviceDisplayLabel(d: {
  label?: string | null;
  deviceId: string;
}): string {
  if (d.label && d.label.trim()) return d.label;
  return shortenDeviceId(d.deviceId);
}
