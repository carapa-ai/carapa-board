import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectItem } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { fetchAccountPreferences, updateAccountQuietHours } from '@/lib/api';
import type { QuietHours } from '@/types';

const quietHoursKey = ['account', 'quiet-hours'] as const;
const DEFAULT_START = '22:00';
const DEFAULT_END = '07:00';

function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** Every IANA zone the browser knows, plus the given ones (e.g. "UTC"). */
function timeZoneOptions(extra: string[]): string[] {
  const known =
    typeof Intl.supportedValuesOf === 'function'
      ? Intl.supportedValuesOf('timeZone')
      : [];
  return [...new Set([...known, ...extra])].sort();
}

/** Opt-in quiet window in which phone/web pushes are held back. */
export function QuietHoursCard() {
  const { t } = useTranslation('account-devices');
  const queryClient = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: quietHoursKey,
    queryFn: async () => (await fetchAccountPreferences()).quietHours ?? null,
  });
  const [enabled, setEnabled] = useState(false);
  const [start, setStart] = useState(DEFAULT_START);
  const [end, setEnd] = useState(DEFAULT_END);
  const [timeZone, setTimeZone] = useState(browserTimeZone);
  const [allowUrgent, setAllowUrgent] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // `undefined` while loading; `null` once loaded with the window off.
  useEffect(() => {
    if (data === undefined) return;
    setEnabled(data !== null);
    setStart(data?.start ?? DEFAULT_START);
    setEnd(data?.end ?? DEFAULT_END);
    setTimeZone(data?.timeZone ?? browserTimeZone());
    setAllowUrgent(data?.allowUrgent ?? true);
  }, [data]);

  const zones = useMemo(
    () => timeZoneOptions([browserTimeZone(), timeZone]),
    [timeZone],
  );

  const save = useMutation({
    mutationFn: (next: QuietHours | null) => updateAccountQuietHours(next),
    onSuccess: (res) => {
      setError(null);
      queryClient.setQueryData(quietHoursKey, res.quietHours ?? null);
      toast.success(t('quietHours.saved'));
    },
    onError: (err: Error) => setError(err.message),
  });

  const dirty =
    data !== undefined &&
    (enabled !== (data !== null) ||
      (enabled &&
        (start !== data?.start ||
          end !== data?.end ||
          timeZone !== data?.timeZone ||
          allowUrgent !== data?.allowUrgent)));

  const onSave = () => {
    setError(null);
    save.mutate(enabled ? { start, end, timeZone, allowUrgent } : null);
  };

  let body: React.ReactNode;
  if (isLoading) {
    body = <Loader2 className="size-4 animate-spin text-muted-foreground" />;
  } else if (isError) {
    body = (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          {t('quietHours.loadFailed')}
        </p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          {t('common:retry')}
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="space-y-4">
        <label className="flex items-center gap-3 text-sm">
          <Switch
            checked={enabled}
            onCheckedChange={setEnabled}
            aria-label={t('quietHours.enable')}
            data-ui="quiet-hours-switch"
          />
          {t('quietHours.enable')}
        </label>
        {enabled && (
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block space-y-1">
              <span className="text-xs text-muted-foreground">
                {t('quietHours.start')}
              </span>
              <Input
                type="time"
                value={start}
                onChange={(e) => setStart(e.target.value)}
                data-ui="quiet-hours-start"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-muted-foreground">
                {t('quietHours.end')}
              </span>
              <Input
                type="time"
                value={end}
                onChange={(e) => setEnd(e.target.value)}
                data-ui="quiet-hours-end"
              />
            </label>
            <div className="block space-y-1">
              <span className="text-xs text-muted-foreground">
                {t('quietHours.timeZone')}
              </span>
              <Select
                value={timeZone}
                onValueChange={setTimeZone}
                aria-label={t('quietHours.timeZone')}
                className="w-full"
                data-ui="quiet-hours-timezone"
              >
                {zones.map((zone) => (
                  <SelectItem key={zone} value={zone}>
                    {zone}
                  </SelectItem>
                ))}
              </Select>
            </div>
          </div>
        )}
        {enabled && (
          <label className="flex items-center gap-3 text-sm">
            <Switch
              checked={allowUrgent}
              onCheckedChange={setAllowUrgent}
              aria-label={t('quietHours.allowUrgent')}
              data-ui="quiet-hours-allow-urgent"
            />
            <span>
              {t('quietHours.allowUrgent')}
              <span className="block text-xs text-muted-foreground">
                {t('quietHours.allowUrgentHint')}
              </span>
            </span>
          </label>
        )}
        {error && (
          <p
            role="alert"
            className="text-sm text-destructive"
            data-ui="quiet-hours-error"
          >
            {error}
          </p>
        )}
        <Button
          size="sm"
          onClick={onSave}
          disabled={!dirty || save.isPending}
          data-ui="quiet-hours-save"
        >
          {save.isPending && <Loader2 className="size-4 animate-spin" />}
          {t('quietHours.save')}
        </Button>
      </div>
    );
  }

  return (
    <Card data-ui="quiet-hours-card">
      <CardContent className="p-6 space-y-4">
        <div className="space-y-1">
          <CardTitle className="text-base">{t('quietHours.title')}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('quietHours.description')}
          </p>
        </div>
        {body}
      </CardContent>
    </Card>
  );
}
