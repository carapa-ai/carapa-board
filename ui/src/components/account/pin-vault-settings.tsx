import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { useTranslation } from 'react-i18next';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Loader2, ShieldCheck, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '@/lib/auth';
import {
  pinVaultStatus,
  enrollPinVault,
  unlockPinVault,
  deletePinVault,
  validateWebVaultPin,
  type DeviceCreds,
  type PinVaultStatus,
} from '@/lib/pin-vault';
import {
  loadPerUserDeviceCreds,
  savePerUserDeviceCreds,
  clearPerUserDeviceCreds,
  vaultDisablePin,
  vaultEnablePin,
  vaultGetAuthToken,
} from '@/lib/session-vault';
import { useVaultConfigured } from './pin-settings';

export function PinVaultSettings() {
  const { t } = useTranslation('account-security');
  const username = useAuth((s) => s.user?.username ?? null);
  // Live biometric state, so toggling Biometric Unlock shows/hides this card
  // immediately without a page reload.
  const vaultConfigured = useVaultConfigured();
  // PIN-vault management is a web-only feature. Native (Android Keystore) and
  // biometric web (Windows Hello / Touch ID) browsers already protect the
  // device keypair at rest; piling a PIN on top would create two competing
  // wrap stores and isn't worth the complexity — render nothing there.
  const applicable = !Capacitor.isNativePlatform() && !vaultConfigured;

  const [status, setStatus] = useState<PinVaultStatus>({
    exists: false,
    attemptsLeft: 5,
    weak: false,
  });
  const [mode, setMode] = useState<'idle' | 'enroll' | 'disable'>('idle');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setStatus(pinVaultStatus(username));
  }, [username]);

  function refreshStatus() {
    setStatus(pinVaultStatus(username));
  }

  function reset() {
    setMode('idle');
    setPin('');
    setConfirmPin('');
    setError('');
  }

  async function handleEnroll() {
    if (!username) return;
    setError('');
    const policyError = validateWebVaultPin(pin);
    if (policyError) {
      // The policy returns one fixed message per rule; an empty PIN always
      // fails the length rule, so its message identifies that rule.
      setError(
        t(
          policyError === validateWebVaultPin('')
            ? 'vault.policyLength'
            : 'vault.policyLettersDigits',
        ),
      );
      return;
    }
    if (pin !== confirmPin) {
      setError(t('vault.mismatch'));
      return;
    }

    // We need a usable keypair to wrap. Before a PIN exists, the current
    // keypair lives in plaintext under `carapa_device_<username>`.
    const creds: DeviceCreds | null = loadPerUserDeviceCreds(username);
    if (!creds) {
      setError(t('vault.noKeypair'));
      return;
    }

    setBusy(true);
    try {
      // The session token joins the keypair inside the wrapped blob so a
      // reload can resume after the PIN is entered.
      const result = await enrollPinVault(
        username,
        pin,
        creds,
        vaultGetAuthToken(),
      );
      if (!result.ok || !result.handle) {
        setError(result.error ?? t('vault.enrollFailed'));
        return;
      }
      // The wrapped blob is now the only at-rest copy: move the live session
      // secrets to memory and remove every plaintext copy.
      vaultEnablePin(username, creds, result.handle);
      clearPerUserDeviceCreds(username);
      refreshStatus();
      reset();
      toast.success(t('vault.enabledToast'));
    } finally {
      setBusy(false);
    }
  }

  async function handleDisable() {
    if (!username) return;
    setError('');
    if (!pin) {
      setError(t('vault.enterCurrent'));
      return;
    }
    setBusy(true);
    try {
      const result = await unlockPinVault(username, pin);
      if (!result.ok) {
        if (result.reason === 'wrong_pin') {
          setPin('');
          setError(
            result.attemptsLeft === 1
              ? t('vault.lastAttempt')
              : t('verify.wrongAttempts', { count: result.attemptsLeft }),
          );
        } else if (result.reason === 'kill_switch') {
          setError(t('vault.killSwitch'));
          refreshStatus();
        } else {
          setError(t('vault.unlockFailed'));
        }
        return;
      }
      // Intentionally move the session back to plaintext storage so signing
      // keeps working post-disable.
      savePerUserDeviceCreds(username, result.creds);
      deletePinVault(username);
      vaultDisablePin(result.creds, result.authToken);
      refreshStatus();
      reset();
      toast.success(t('vault.disabledToast'));
    } finally {
      setBusy(false);
    }
  }

  if (!applicable) return null;

  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="text-base flex items-center gap-2">
              {t('vault.title')}
              {status.exists ? (
                <Badge className="text-[10px] px-1.5 py-0 bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/50 dark:text-emerald-300 dark:border-emerald-800">
                  {t('vault.enabled')}
                </Badge>
              ) : (
                <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                  {t('status.off')}
                </Badge>
              )}
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              {t('vault.description')}
            </p>
            {status.exists && status.weak && (
              <p
                data-ui="pin-vault-weak-warning"
                className="text-xs text-amber-700 dark:text-amber-400 flex items-start gap-1"
              >
                <ShieldAlert className="size-3 mt-0.5 shrink-0" />
                {t('vault.weakWarning')}
              </p>
            )}
            {status.exists && status.attemptsLeft < 5 && (
              <p className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1">
                <ShieldAlert className="size-3" />
                {t('vault.attemptsLeft', { count: status.attemptsLeft })}
              </p>
            )}
          </div>
        </div>

        {mode === 'idle' && (
          <div className="flex items-center gap-2">
            {!status.exists ? (
              <Button size="sm" onClick={() => setMode('enroll')}>
                <ShieldCheck className="size-3.5 mr-1" />
                {t('vault.setUp')}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setMode('disable')}
              >
                {t('vault.disable')}
              </Button>
            )}
          </div>
        )}

        {mode === 'enroll' && (
          <div className="space-y-3 pt-2 border-t">
            <p className="text-xs text-muted-foreground">
              {t('vault.enrollHint')}
            </p>
            <Input
              type="password"
              placeholder={t('placeholders.newPin')}
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              autoFocus
              autoComplete="new-password"
            />
            <Input
              type="password"
              placeholder={t('placeholders.confirmPin')}
              value={confirmPin}
              onChange={(e) => setConfirmPin(e.target.value)}
              autoComplete="new-password"
            />
            <p className="text-xs text-muted-foreground">
              {t('vault.policyHint')}
            </p>
            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={reset} disabled={busy}>
                {t('common:cancel')}
              </Button>
              <Button
                size="sm"
                onClick={handleEnroll}
                disabled={busy || !pin || !confirmPin}
              >
                {busy && <Loader2 className="size-3.5 mr-1 animate-spin" />}
                {t('vault.enable')}
              </Button>
            </div>
          </div>
        )}

        {mode === 'disable' && (
          <div className="space-y-3 pt-2 border-t">
            <p className="text-xs text-muted-foreground">
              {t('vault.disableHint')}
            </p>
            <Input
              type="password"
              placeholder={t('placeholders.currentPin')}
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              autoFocus
              autoComplete="off"
            />
            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={reset} disabled={busy}>
                {t('common:cancel')}
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={handleDisable}
                disabled={busy || !pin}
              >
                {busy && <Loader2 className="size-3.5 mr-1 animate-spin" />}
                {t('vault.disable')}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
