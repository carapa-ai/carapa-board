import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/lib/auth';
import { useStore } from '@/store';

/**
 * Shown instead of the composer while no runtime can run because no provider
 * account is connected. `accountConnected` is true when the listing already
 * holds an account that the runtime catalog does not use.
 */
export function ChatWelcomePanel({
  accountConnected,
}: {
  accountConnected: boolean;
}) {
  const { t } = useTranslation('chat-parts');
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const openAdminOverlay = useStore((s) => s.openAdminOverlay);
  return (
    <div
      data-ui="chat-welcome"
      role="status"
      className="mx-auto flex max-w-4xl flex-col items-center gap-3 rounded-xl border border-border bg-muted/30 px-6 py-8 text-center"
    >
      <h2 className="text-base font-semibold">{t('welcome.heading')}</h2>
      <p className="max-w-md text-sm text-muted-foreground">
        {accountConnected
          ? t('welcome.accountWithoutRuntime')
          : t('welcome.connectAccount')}
      </p>
      {isAdmin ? (
        <Button
          data-ui="chat-welcome-connect"
          onClick={() => openAdminOverlay('provider-accounts')}
        >
          <KeyRound />
          {t('welcome.connectButton')}
        </Button>
      ) : (
        <p className="max-w-md text-sm text-muted-foreground">
          {t('welcome.contactAdmin')}
        </p>
      )}
    </div>
  );
}

/**
 * Wrapper of the chat composer that renders nothing while it is closed, so the
 * composer's inputs are not mounted behind the welcome panel.
 */
export function ComposerSlot({
  closed,
  className,
  children,
}: {
  closed: boolean;
  className: string;
  children: ReactNode;
}) {
  return closed ? null : <div className={className}>{children}</div>;
}
