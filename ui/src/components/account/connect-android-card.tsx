import { useEffect, useId, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  HOME_URL,
  REMOTE_URL,
  type PublishedAndroidApp,
  type ServerConfig,
  buildServerLink,
  parseCertSha256,
  parseOtaPublicKey,
  parseServerUrl,
} from '@/lib/api-config';
import {
  fetchAndroidPairingInfo,
  fetchPresentedCertificate,
  fetchPublishedAndroidApp,
} from '@/lib/api';
import { copyToClipboard } from '@/lib/utils';
import { detectWebConnectionMode } from '@/hooks/use-network-detection';

type PairingInfo = { otaPublicKey: string | null };
/** What the board sees at one address; certSha256 null when unreachable. */
type PresentedCert = { certSha256: string | null; trusted: boolean };

/**
 * Web-UI section that turns the server addresses into a `carapaboard://`
 * setup link and QR code the Android app opens (scan with the phone camera).
 * The link carries origins plus, when chosen, the fingerprint of the
 * certificate each address presents and the OTA public key, never credentials.
 */
export function ConnectAndroidCard() {
  const { t } = useTranslation('account-devices');
  const fieldId = useId();
  const panelId = useId();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const downloadCanvasRef = useRef<HTMLCanvasElement>(null);
  const [homeInput, setHomeInput] = useState('');
  const [remoteInput, setRemoteInput] = useState('');
  // null while loading; 'failed' when the endpoint could not be read.
  const [pairing, setPairing] = useState<PairingInfo | 'failed' | null>(null);
  // Per address URL; 'loading' while the board reads it.
  const [certs, setCerts] = useState<Record<string, PresentedCert | 'loading'>>(
    {},
  );
  // Explicit user choice per address; unset means the default below.
  const [pinChoice, setPinChoice] = useState<
    Partial<Record<'homeUrl' | 'remoteUrl', boolean>>
  >({});

  // The published APK: undefined while loading, null when none or failed.
  const [app, setApp] = useState<PublishedAndroidApp | null | undefined>(
    undefined,
  );

  // Pairing is a rare one-time setup, so the card starts collapsed and the
  // network probes below only run once the panel is expanded.
  const [expanded, setExpanded] = useState(false);

  // Load the published APK once the panel is expanded.
  useEffect(() => {
    if (Capacitor.isNativePlatform() || !expanded || app !== undefined) return;
    let cancelled = false;
    void fetchPublishedAndroidApp()
      .catch(() => null)
      .then((published) => {
        if (!cancelled) setApp(published);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, app]);

  // Load the OTA key once the panel is expanded.
  useEffect(() => {
    if (Capacitor.isNativePlatform() || !expanded || pairing !== null) return;
    let cancelled = false;
    void fetchAndroidPairingInfo()
      .then((info) => {
        if (!cancelled) {
          setPairing({ otaPublicKey: parseOtaPublicKey(info.otaPublicKey) });
        }
      })
      .catch(() => {
        if (!cancelled) setPairing('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, pairing]);

  // Prefill this origin once the home/remote classification has resolved,
  // and the other field with the board's configured address for that side
  // (VITE_LOCAL_IP / VITE_API_URL) when the build has two distinct ones,
  // without overwriting anything typed meanwhile.
  useEffect(() => {
    if (Capacitor.isNativePlatform() || !expanded) return;
    let cancelled = false;
    void detectWebConnectionMode().then((mode) => {
      if (cancelled) return;
      const origin = window.location.origin;
      const [setThis, setOther, other] =
        mode === 'home'
          ? [setHomeInput, setRemoteInput, REMOTE_URL]
          : [setRemoteInput, setHomeInput, HOME_URL];
      setThis((current) => current || origin);
      if (HOME_URL !== REMOTE_URL && other !== origin) {
        setOther((current) => current || other);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [expanded]);

  const fields = [
    { key: 'homeUrl', label: t('android.homeUrl'), value: homeInput },
    { key: 'remoteUrl', label: t('android.remoteUrl'), value: remoteInput },
  ] as const;
  const config: ServerConfig = {};
  const errors: Partial<Record<keyof ServerConfig, string>> = {};
  for (const { key, value } of fields) {
    if (!value.trim()) continue;
    const result = parseServerUrl(value);
    if ('error' in result) errors[key] = result.error;
    else config[key] = result.url;
  }
  const valid =
    Object.keys(errors).length === 0 && (config.homeUrl || config.remoteUrl);
  const info = pairing && pairing !== 'failed' ? pairing : null;
  const { homeUrl, remoteUrl } = config;

  // Ask the board which certificate each address presents, after typing
  // pauses. A reverse proxy in front of the board has its own certificate.
  useEffect(() => {
    if (Capacitor.isNativePlatform() || !expanded) return;
    const urls = [homeUrl, remoteUrl].filter(
      (url): url is string => !!url && !(url in certs),
    );
    if (urls.length === 0) return;
    const timer = setTimeout(() => {
      for (const url of urls) {
        setCerts((current) => ({ ...current, [url]: 'loading' }));
        void fetchPresentedCertificate(url)
          .then((result) => ({
            certSha256: parseCertSha256(result.certSha256),
            trusted: result.trusted === true,
          }))
          .catch(() => ({ certSha256: null, trusted: false }))
          .then((result) =>
            setCerts((current) => ({ ...current, [url]: result })),
          );
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [homeUrl, remoteUrl, certs, expanded]);

  const presented = (key: 'homeUrl' | 'remoteUrl') => {
    const url = config[key];
    const cert = url ? certs[url] : undefined;
    return cert && cert !== 'loading' ? cert : null;
  };
  // Pin by default only when the certificate is not publicly trusted.
  const pinned = (key: 'homeUrl' | 'remoteUrl') => {
    const cert = presented(key);
    return !!cert?.certSha256 && (pinChoice[key] ?? !cert.trusted);
  };
  const homeCert = presented('homeUrl')?.certSha256;
  const remoteCert = presented('remoteUrl')?.certSha256;
  if (homeCert && pinned('homeUrl')) config.homeCertSha256 = homeCert;
  if (remoteCert && pinned('remoteUrl')) config.remoteCertSha256 = remoteCert;
  if (info?.otaPublicKey) config.otaPublicKey = info.otaPublicKey;
  // No code until every address has been read, so a scan never misses a pin.
  const certsPending = [homeUrl, remoteUrl].some(
    (url) => url && (!(url in certs) || certs[url] === 'loading'),
  );
  const link = valid && !certsPending ? buildServerLink(config) : null;
  // The phone downloads from the Remote URL when it is valid, else Home / LAN.
  const downloadKey = config.remoteUrl ? 'remoteUrl' : 'homeUrl';
  const downloadBase = config[downloadKey];
  const downloadUrl =
    app && downloadBase ? `${downloadBase}/android-app/download` : null;
  const downloadCert = presented(downloadKey);
  const downloadUntrusted =
    !!downloadCert?.certSha256 && downloadCert.trusted === false;

  // Redraw when the panel remounts the canvases after a collapse/expand,
  // not only when the link itself changes.
  useEffect(() => {
    if (!expanded || !link) return;
    let cancelled = false;
    void import('qrcode').then((QRCode) => {
      if (!cancelled && canvasRef.current) {
        void QRCode.toCanvas(canvasRef.current, link, {
          width: 220,
          margin: 2,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [expanded, link]);

  useEffect(() => {
    if (!expanded || !downloadUrl) return;
    let cancelled = false;
    void import('qrcode').then((QRCode) => {
      if (!cancelled && downloadCanvasRef.current) {
        void QRCode.toCanvas(downloadCanvasRef.current, downloadUrl, {
          width: 220,
          margin: 2,
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [expanded, downloadUrl]);

  // The app has its own Server editor; the QR is for another phone.
  if (Capacitor.isNativePlatform()) return null;

  return (
    <Card data-ui="connect-android-card">
      <CardContent className="p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="text-base">{t('android.title')}</CardTitle>
            <p className="text-sm text-muted-foreground">
              {t('android.summary')}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-ui="connect-android-toggle"
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={() => setExpanded((open) => !open)}
          >
            {expanded ? t('android.collapse') : t('android.expand')}
          </Button>
        </div>
        {expanded && (
          <div
            id={panelId}
            className="space-y-4"
            data-ui="connect-android-panel"
          >
            {app === null && (
              <p className="text-xs text-muted-foreground">
                {t('android.noDownload')}
              </p>
            )}
            {app && (
              <div className="space-y-3" data-ui="connect-android-install-step">
                <h3 className="text-sm font-medium">{t('android.step1')}</h3>
                <p className="text-sm">
                  {t('android.version', {
                    versionName: app.versionName,
                    versionCode: app.versionCode,
                  })}
                </p>
                {downloadUrl ? (
                  <>
                    <canvas
                      ref={downloadCanvasRef}
                      className="rounded-md"
                      aria-label={t('android.downloadQrLabel')}
                    />
                    <a
                      href={downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block break-all text-sm underline"
                    >
                      {downloadUrl}
                    </a>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={async () =>
                        (await copyToClipboard(downloadUrl))
                          ? toast.success(t('android.linkCopied'))
                          : toast.error(t('android.copyFailed'))
                      }
                    >
                      {t('android.copyLink')}
                    </Button>
                    {downloadUntrusted && (
                      <p className="text-xs text-muted-foreground">
                        {t('android.untrustedCert')}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t('android.enterAddress')}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  {t('android.installHint')}
                </p>
              </div>
            )}
            {app && (
              <h3 className="text-sm font-medium">{t('android.step2')}</h3>
            )}
            <p className="text-sm text-muted-foreground">
              {t('android.scanHint')}
            </p>
            {fields.map(({ key, label, value }) => (
              <div key={key} className="space-y-1">
                <label htmlFor={`${fieldId}-${key}`} className="text-sm">
                  {label}
                </label>
                <Input
                  id={`${fieldId}-${key}`}
                  type="url"
                  placeholder="https://board.example.com"
                  value={value}
                  onChange={(e) =>
                    (key === 'homeUrl' ? setHomeInput : setRemoteInput)(
                      e.target.value,
                    )
                  }
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-invalid={!!errors[key]}
                />
                {errors[key] && (
                  <p className="text-xs text-destructive">{errors[key]}</p>
                )}
                {!errors[key] && presented(key)?.certSha256 && (
                  <label className="flex items-start gap-2 text-xs">
                    <Checkbox
                      className="mt-0.5"
                      checked={pinned(key)}
                      onCheckedChange={(checked) =>
                        setPinChoice((current) => ({
                          ...current,
                          [key]: checked === true,
                        }))
                      }
                    />
                    <span>
                      {t('android.pinCertificate', {
                        fingerprint: shortFingerprint(
                          presented(key)!.certSha256!,
                        ),
                      })}
                    </span>
                  </label>
                )}
                {!errors[key] &&
                  presented(key) &&
                  !presented(key)!.certSha256 && (
                    <p className="text-xs text-muted-foreground">
                      {t('android.unreachable')}
                    </p>
                  )}
              </div>
            ))}
            {pairing === 'failed' && (
              <p className="text-xs text-muted-foreground">
                {t('android.keyFailed')}
              </p>
            )}
            {valid && certsPending && (
              <div
                className="flex items-center gap-2 text-sm text-muted-foreground"
                data-ui="connect-android-certs-loading"
              >
                <Loader2 className="size-4 animate-spin" />
                {t('android.checkingCerts')}
              </div>
            )}
            {link && (
              <div className="space-y-3">
                <canvas
                  ref={canvasRef}
                  className="rounded-md"
                  aria-label={t('android.serverQrLabel')}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={async () =>
                    (await copyToClipboard(link))
                      ? toast.success(t('android.linkCopied'))
                      : toast.error(t('android.copyFailed'))
                  }
                >
                  {t('android.copyLink')}
                </Button>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function shortFingerprint(sha256: string): string {
  return `${sha256.slice(0, 8)}…${sha256.slice(-8)}`;
}
