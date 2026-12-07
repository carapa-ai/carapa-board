import { useEffect, useRef, useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Check, Copy, Loader2, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { completeMcpLogin } from '@/lib/api';
import { copyToClipboard } from '@/lib/utils';

type Outcome =
  | { state: 'working' }
  | { state: 'done' }
  | { state: 'failed'; reason: string };

function CallbackShell({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-ui="mcp-oauth-callback-page"
      className="flex min-h-screen items-center justify-center bg-background p-4 text-foreground"
    >
      <Card className="w-full max-w-md">
        <CardContent className="space-y-4 p-6">{children}</CardContent>
      </Card>
    </div>
  );
}

export function McpOAuthCallbackPage({ loginId }: { loginId: string }) {
  const { t } = useTranslation('admin');
  // Captured before the query is removed from the address bar.
  const [callbackUrl] = useState(() => window.location.href);
  const [outcome, setOutcome] = useState<Outcome>({ state: 'working' });
  const [copied, setCopied] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const request = completeMcpLogin(loginId, callbackUrl);
    // The authorization code must not stay in the address bar or history.
    window.history.replaceState(null, '', window.location.pathname);
    request.then(
      () => setOutcome({ state: 'done' }),
      (err: unknown) =>
        setOutcome({
          state: 'failed',
          reason: err instanceof Error ? err.message : String(err),
        }),
    );
  }, [loginId, callbackUrl]);

  if (outcome.state === 'working') {
    return (
      <CallbackShell>
        <p
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground"
        >
          <Loader2 className="size-4 animate-spin" />
          {t('mcp.callback.working')}
        </p>
      </CallbackShell>
    );
  }

  if (outcome.state === 'done') {
    return (
      <CallbackShell>
        <div data-ui="mcp-oauth-callback-success" className="space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-5 shrink-0 text-primary" />
            <CardTitle className="text-base">
              {t('mcp.callback.successTitle')}
            </CardTitle>
          </div>
          <p role="status" className="text-sm text-muted-foreground">
            {t('mcp.callback.success')}
          </p>
          {/* A full page load: the root layout picks its shell from the URL once. */}
          <a
            href="/admin/mcp-connections"
            className="text-sm font-medium text-primary underline"
          >
            {t('mcp.callback.openConnections')}
          </a>
        </div>
      </CallbackShell>
    );
  }

  return (
    <CallbackShell>
      <div data-ui="mcp-oauth-callback-failed" className="space-y-3">
        <div className="flex items-center gap-2">
          <ShieldAlert className="size-5 shrink-0 text-destructive" />
          <CardTitle className="text-base">
            {t('mcp.callback.failedTitle')}
          </CardTitle>
        </div>
        <p role="alert" className="break-words text-sm text-destructive">
          {outcome.reason}
        </p>
        <p className="text-sm text-muted-foreground">
          {t('mcp.callback.manualHelp')}
        </p>
        <code
          data-ui="mcp-oauth-callback-url"
          className="block max-h-32 overflow-auto break-all rounded-md border bg-muted p-2 font-mono text-xs"
        >
          {callbackUrl}
        </code>
        <Button
          variant="outline"
          onClick={() =>
            void copyToClipboard(callbackUrl).then((ok) => {
              setCopied(ok);
              if (ok) setTimeout(() => setCopied(false), 2000);
            })
          }
        >
          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          {copied ? t('mcp.callback.copied') : t('mcp.callback.copy')}
        </Button>
      </div>
    </CallbackShell>
  );
}

function McpOAuthCallbackRoute() {
  const { loginId } = Route.useParams();
  return <McpOAuthCallbackPage loginId={loginId} />;
}

export const Route = createFileRoute('/mcp-oauth/callback/$loginId')({
  component: McpOAuthCallbackRoute,
});
