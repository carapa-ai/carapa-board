import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Capacitor } from '@capacitor/core';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import {
  disableWebPush,
  enableWebPush,
  getWebPushState,
  type WebPushState,
} from '@/lib/web-push';

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Browser notifications (Web Push) for this device. Web only. */
export function WebPushCard() {
  const { t } = useTranslation('account-preferences');
  // null while loading; 'failed' when the server config could not be read.
  const [state, setState] = useState<WebPushState | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setState(await getWebPushState());
    } catch (err) {
      console.warn('[web-push] could not read the state', err);
      setState('failed');
    }
  }, []);

  const retry = useCallback(async () => {
    setRetrying(true);
    try {
      await refresh();
    } finally {
      setRetrying(false);
    }
  }, [refresh]);

  useEffect(() => {
    if (Capacitor.isNativePlatform()) return;
    void refresh();
  }, [refresh]);

  if (Capacitor.isNativePlatform()) return null;

  const turnOn = async () => {
    setBusy(true);
    try {
      await enableWebPush();
    } catch (err) {
      toast.error(t('webPush.turnOnFailed', { message: errorMessage(err) }));
    } finally {
      await refresh();
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    try {
      await disableWebPush();
    } catch (err) {
      toast.error(t('webPush.turnOffFailed', { message: errorMessage(err) }));
    } finally {
      await refresh();
      setBusy(false);
    }
  };

  let body: React.ReactNode = null;
  if (state === null) {
    body = <Loader2 className="size-4 animate-spin text-muted-foreground" />;
  } else if (state === 'failed') {
    body = (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">{t('webPush.failed')}</p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void retry()}
          disabled={retrying}
        >
          {retrying && <Loader2 className="size-4 animate-spin" />}
          {t('common:retry')}
        </Button>
      </div>
    );
  } else if (state.kind === 'server-off') {
    body = (
      <p className="text-sm text-muted-foreground">{t('webPush.serverOff')}</p>
    );
  } else if (state.kind === 'unsupported') {
    body = (
      <p className="text-sm text-muted-foreground">
        {state.iosNeedsInstall
          ? t('webPush.iosNeedsInstall')
          : t('webPush.unsupported')}
      </p>
    );
  } else if (state.kind === 'denied') {
    body = (
      <p className="text-sm text-muted-foreground">{t('webPush.denied')}</p>
    );
  } else if (state.kind === 'off') {
    body = (
      <Button size="sm" onClick={() => void turnOn()} disabled={busy}>
        {busy && <Loader2 className="size-4 animate-spin" />}
        {t('webPush.turnOn')}
      </Button>
    );
  } else {
    body = (
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm">{t('webPush.isOn')}</p>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void turnOff()}
          disabled={busy}
        >
          {busy && <Loader2 className="size-4 animate-spin" />}
          {t('webPush.turnOff')}
        </Button>
      </div>
    );
  }

  return (
    <Card data-ui="web-push-card">
      <CardContent className="p-6 space-y-4">
        <div className="space-y-1">
          <CardTitle className="text-base">{t('webPush.title')}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('webPush.description')}
          </p>
        </div>
        {body}
      </CardContent>
    </Card>
  );
}
