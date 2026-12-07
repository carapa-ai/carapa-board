import { useEffect, useState, type FormEvent } from 'react';
import { Capacitor } from '@capacitor/core';
import i18next from 'i18next';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { Fingerprint, Loader2, Lock, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import {
  nativeHasDuressPin,
  nativeSetDuressPin,
  nativeClearDuressPin,
} from '@/lib/push-bridge';
import { hasAppPin, setAppPin, verifyAppPin, clearAppPin } from '@/lib/app-pin';
import { logout, useAuth } from '@/lib/auth';
import { runDuressSequence } from '@/lib/duress';
import { getDuressInstructions, setDuressInstructions } from '@/lib/api';
import {
  vaultGetCredentialId,
  vaultIsConfigured,
  vaultRemoveBiometric,
  vaultPopulate,
  vaultWrapAndPersist,
} from '@/lib/session-vault';
import {
  webauthnAssertWithPRF,
  webauthnPlatformAvailable,
  webauthnRegister,
  webauthnSupported,
} from '@/lib/webauthn';

const APP_PIN_MIN = 4;
const APP_PIN_MAX = 16;

const NS = 'account-security';

type NormalMode = 'idle' | 'setup' | 'change' | 'remove';
type DuressMode = 'idle' | 'setup' | 'remove' | 'instructions';

function isAndroidNative(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

// Biometric vault configuration lives in localStorage + module memory, so
// sibling cards (PIN vault, duress instructions) can't observe changes
// through props. BiometricUnlockCard dispatches this event after enabling or
// removing biometrics; the hook below re-reads vaultIsConfigured() so every
// consumer stays in sync without a page reload.
const VAULT_CONFIG_CHANGED_EVENT = 'carapa:vault-config-changed';

export function notifyVaultConfigChanged(): void {
  window.dispatchEvent(new Event(VAULT_CONFIG_CHANGED_EVENT));
}

/** Live view of vaultIsConfigured() that re-reads when the vault config changes. */
export function useVaultConfigured(): boolean {
  const [configured, setConfigured] = useState(() => vaultIsConfigured());
  useEffect(() => {
    const sync = () => setConfigured(vaultIsConfigured());
    sync();
    window.addEventListener(VAULT_CONFIG_CHANGED_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(VAULT_CONFIG_CHANGED_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return configured;
}

// Consistent status pill rendered next to every Security card title:
// emerald when on, secondary when off (same styling as the PIN vault card).
function StatusBadge({ on }: { on: boolean }) {
  const { t } = useTranslation('account-security');
  return on ? (
    <Badge className="text-[10px] px-1.5 py-0 bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/50 dark:text-emerald-300 dark:border-emerald-800">
      {t('status.on')}
    </Badge>
  ) : (
    <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
      {t('status.off')}
    </Badge>
  );
}

function pinInputProps(value: string, setValue: (v: string) => void) {
  return {
    type: 'password' as const,
    inputMode: 'numeric' as const,
    autoComplete: 'off',
    value,
    maxLength: APP_PIN_MAX,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      setValue(e.target.value.replace(/\D/g, '')),
  };
}

function isValidNewPin(pin: string, confirm: string): string | null {
  if (pin.length < APP_PIN_MIN)
    return i18next.t('validation.tooShort', { ns: NS, count: APP_PIN_MIN });
  if (pin.length > APP_PIN_MAX)
    return i18next.t('validation.tooLong', { ns: NS, count: APP_PIN_MAX });
  if (!/^\d+$/.test(pin)) return i18next.t('validation.digitsOnly', { ns: NS });
  if (pin !== confirm) return i18next.t('validation.mismatch', { ns: NS });
  return null;
}

/**
 * Translate a wrong/kill_switch verifier outcome into something the user
 * sees in a settings form. Returns true if the kill-switch fired (caller
 * should bail out — the AuthGate is about to take over).
 */
export async function handleVerifyFailure(
  verify: Awaited<ReturnType<typeof verifyAppPin>>,
  setError: (s: string) => void,
): Promise<boolean> {
  if (verify.ok) return false;
  if (verify.reason === 'wrong') {
    const left = verify.attemptsRemaining;
    setError(
      left === 1
        ? i18next.t('verify.lastAttempt', { ns: NS })
        : i18next.t('verify.wrongAttempts', { ns: NS, count: left }),
    );
  } else if (verify.reason === 'kill_switch') {
    toast.error(i18next.t('verify.killSwitch', { ns: NS }));
    await logout();
    return true;
  } else if (verify.reason === 'duress') {
    // Duress PIN typed into a settings form: the user unlocked with the
    // normal PIN, so nothing has signalled duress yet. Run the full sequence;
    // no toast, so the coercer only sees the generic connection-error screen.
    await runDuressSequence();
    return true;
  } else if (verify.reason === 'error') {
    setError(verify.message ?? i18next.t('verify.failed', { ns: NS }));
  } else {
    setError(i18next.t('verify.noPin', { ns: NS }));
  }
  return false;
}

export function PinSettings() {
  // Two completely separate backends. Android stays on the hardware-backed
  // PIN (Keystore HMAC) + duress flow. Web/iOS uses WebAuthn-PRF to
  // wrap the session vault — no PIN UX, no kill-switch (the OS
  // rate-limits biometric attempts on its own).
  if (isAndroidNative()) return <AndroidPinSettings />;
  return <BiometricSettings />;
}

function AndroidPinSettings() {
  const { t } = useTranslation('account-security');
  const userId = useAuth((s) => s.user?.id ?? null);
  const [hasPin, setHasPin] = useState<boolean | null>(null);
  const [hasDuress, setHasDuress] = useState<boolean>(false);

  async function refresh() {
    if (!userId) {
      setHasPin(false);
      setHasDuress(false);
      return;
    }
    const [has, hasD] = await Promise.all([
      hasAppPin(userId),
      nativeHasDuressPin(userId),
    ]);
    setHasPin(has);
    setHasDuress(hasD);
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (hasPin === null) {
    return (
      <Card>
        <CardContent className="p-6 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('common:loading')}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <NormalPinCard userId={userId} hasPin={hasPin} onChanged={refresh} />
      {/* Duress PIN is only meaningful once a normal PIN is in place —
          the native side rejects duress setup without one, and the
          duress flow piggybacks on the normal PIN's lock screen. */}
      {hasPin && (
        <DuressPinCard
          userId={userId}
          hasDuress={hasDuress}
          onChanged={refresh}
        />
      )}
    </div>
  );
}

// ──── Normal app PIN ─────────────────────────────────────────────────

function NormalPinCard({
  userId,
  hasPin,
  onChanged,
}: {
  userId: string | null;
  hasPin: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation('account-security');
  const [mode, setMode] = useState<NormalMode>('idle');

  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <div className="space-y-1">
          <CardTitle className="text-base flex items-center gap-2">
            <Lock className="size-4" />
            {t('appPin.title')}
            <StatusBadge on={hasPin} />
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('appPin.description')}
          </p>
        </div>

        {mode === 'idle' && (
          <div className="flex items-center justify-end gap-4">
            <div className="flex gap-2">
              {hasPin ? (
                <>
                  <Button variant="outline" onClick={() => setMode('change')}>
                    {t('appPin.change')}
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={() => setMode('remove')}
                  >
                    {t('appPin.remove')}
                  </Button>
                </>
              ) : (
                <Button onClick={() => setMode('setup')}>
                  {t('appPin.setUp')}
                </Button>
              )}
            </div>
          </div>
        )}

        {mode === 'setup' && (
          <SetupForm
            userId={userId}
            onCancel={() => setMode('idle')}
            onDone={async () => {
              await onChanged();
              setMode('idle');
            }}
          />
        )}
        {mode === 'change' && (
          <ChangeForm
            userId={userId}
            onCancel={() => setMode('idle')}
            onDone={async () => {
              await onChanged();
              setMode('idle');
            }}
          />
        )}
        {mode === 'remove' && (
          <RemoveForm
            userId={userId}
            onCancel={() => setMode('idle')}
            onDone={async () => {
              await onChanged();
              setMode('idle');
            }}
          />
        )}
      </CardContent>
    </Card>
  );
}

function SetupForm({
  userId,
  onCancel,
  onDone,
}: {
  userId: string | null;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('account-security');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const v = isValidNewPin(pin, confirm);
    if (v) {
      setError(v);
      return;
    }
    setError('');
    setBusy(true);
    try {
      const r = await setAppPin(userId, pin);
      if (!r.ok) {
        setError(r.message ?? t('appPin.setFailed'));
        return;
      }
      toast.success(t('appPin.enabledToast'));
      onDone();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 border-t pt-4">
      <p className="text-sm text-muted-foreground">
        {t('appPin.setHint', { min: APP_PIN_MIN, max: APP_PIN_MAX })}
      </p>
      <Input
        placeholder={t('placeholders.newPin')}
        autoFocus
        {...pinInputProps(pin, setPin)}
      />
      <Input
        placeholder={t('placeholders.confirmPin')}
        {...pinInputProps(confirm, setConfirm)}
      />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={busy}
        >
          {t('common:cancel')}
        </Button>
        <Button
          type="submit"
          disabled={busy || pin.length < APP_PIN_MIN || pin !== confirm}
        >
          {busy && <Loader2 className="size-4 mr-2 animate-spin" />}
          {t('appPin.set')}
        </Button>
      </div>
    </form>
  );
}

function ChangeForm({
  userId,
  onCancel,
  onDone,
}: {
  userId: string | null;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('account-security');
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (current.length < APP_PIN_MIN) {
      setError(t('appPin.enterCurrent'));
      return;
    }
    const v = isValidNewPin(pin, confirm);
    if (v) {
      setError(v);
      return;
    }
    if (pin === current) {
      setError(t('appPin.mustDiffer'));
      return;
    }
    setError('');
    setBusy(true);
    try {
      const verify = await verifyAppPin(userId, current);
      if (!verify.ok) {
        if (await handleVerifyFailure(verify, setError)) return;
        return;
      }
      const r = await setAppPin(userId, pin);
      if (!r.ok) {
        setError(r.message ?? t('appPin.updateFailed'));
        return;
      }
      toast.success(t('appPin.updatedToast'));
      onDone();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 border-t pt-4">
      <Input
        placeholder={t('placeholders.currentPin')}
        autoFocus
        {...pinInputProps(current, setCurrent)}
      />
      <Input
        placeholder={t('placeholders.newPin')}
        {...pinInputProps(pin, setPin)}
      />
      <Input
        placeholder={t('placeholders.confirmNewPin')}
        {...pinInputProps(confirm, setConfirm)}
      />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={busy}
        >
          {t('common:cancel')}
        </Button>
        <Button
          type="submit"
          disabled={
            busy ||
            current.length < APP_PIN_MIN ||
            pin.length < APP_PIN_MIN ||
            pin !== confirm
          }
        >
          {busy && <Loader2 className="size-4 mr-2 animate-spin" />}
          {t('common:save')}
        </Button>
      </div>
    </form>
  );
}

function RemoveForm({
  userId,
  onCancel,
  onDone,
}: {
  userId: string | null;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('account-security');
  const [current, setCurrent] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (current.length < APP_PIN_MIN) {
      setError(t('appPin.enterCurrent'));
      return;
    }
    setError('');
    setBusy(true);
    try {
      const verify = await verifyAppPin(userId, current);
      if (!verify.ok) {
        if (await handleVerifyFailure(verify, setError)) return;
        return;
      }
      // Removing the PIN also removes the duress PIN — duress without
      // a normal PIN is not a meaningful state (the lock screen has
      // nothing to gate against), and the native verifyPin path returns
      // NoPin if no normal verifier is stored.
      await nativeClearDuressPin(userId);
      await clearAppPin(userId);
      toast.success(t('appPin.removedToast'));
      onDone();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 border-t pt-4">
      <p className="text-sm text-muted-foreground">{t('appPin.removeHint')}</p>
      <Input
        placeholder={t('placeholders.currentPin')}
        autoFocus
        {...pinInputProps(current, setCurrent)}
      />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={busy}
        >
          {t('common:cancel')}
        </Button>
        <Button
          type="submit"
          variant="destructive"
          disabled={busy || current.length < APP_PIN_MIN}
        >
          {busy && <Loader2 className="size-4 mr-2 animate-spin" />}
          {t('appPin.remove')}
        </Button>
      </div>
    </form>
  );
}

// ──── Duress PIN ─────────────────────────────────────────────────────

function DuressPinCard({
  userId,
  hasDuress,
  onChanged,
}: {
  userId: string | null;
  hasDuress: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation('account-security');
  const [mode, setMode] = useState<DuressMode>('idle');

  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <div className="space-y-1">
          <CardTitle className="text-base flex items-center gap-2">
            <ShieldAlert className="size-4" />
            {t('duress.title')}
            <StatusBadge on={hasDuress} />
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('duress.description')}
          </p>
        </div>

        {mode === 'idle' && (
          <div className="flex items-center justify-end gap-4">
            <div className="flex gap-2">
              {hasDuress ? (
                <>
                  <Button
                    variant="outline"
                    onClick={() => setMode('instructions')}
                  >
                    {t('duress.emergencyInstructions')}
                  </Button>
                  <Button variant="outline" onClick={() => setMode('setup')}>
                    {t('duress.change')}
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={() => setMode('remove')}
                  >
                    {t('duress.remove')}
                  </Button>
                </>
              ) : (
                <Button onClick={() => setMode('setup')}>
                  {t('duress.setUp')}
                </Button>
              )}
            </div>
          </div>
        )}

        {mode === 'setup' && (
          <DuressSetupForm
            userId={userId}
            onCancel={() => setMode('idle')}
            onDone={async () => {
              await onChanged();
              setMode('idle');
            }}
          />
        )}

        {mode === 'remove' && (
          <DuressRemoveForm
            userId={userId}
            onCancel={() => setMode('idle')}
            onDone={async () => {
              await onChanged();
              setMode('idle');
            }}
          />
        )}

        {mode === 'instructions' && (
          <AndroidDuressInstructionsForm
            userId={userId}
            onClose={() => setMode('idle')}
          />
        )}
      </CardContent>
    </Card>
  );
}

function DuressSetupForm({
  userId,
  onCancel,
  onDone,
}: {
  userId: string | null;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('account-security');
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const v = isValidNewPin(pin, confirm);
    if (v) {
      setError(v);
      return;
    }
    setError('');
    setBusy(true);
    try {
      const r = await nativeSetDuressPin(userId ?? '', pin);
      if (!r.ok) {
        if (r.reason === 'same_as_normal') {
          setError(t('duress.sameAsNormal'));
        } else if (r.reason === 'no_normal_pin') {
          setError(t('duress.noNormalPin'));
        } else if (r.reason === 'length') {
          setError(r.message ?? t('duress.lengthOutOfRange'));
        } else {
          setError(r.message ?? t('duress.setFailed'));
        }
        return;
      }
      toast.success(t('duress.savedToast'));
      onDone();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 border-t pt-4">
      <p className="text-sm text-muted-foreground">
        {t('duress.setHint', { min: APP_PIN_MIN, max: APP_PIN_MAX })}
      </p>
      <Input
        placeholder={t('placeholders.duressPin')}
        autoFocus
        {...pinInputProps(pin, setPin)}
      />
      <Input
        placeholder={t('placeholders.confirmDuressPin')}
        {...pinInputProps(confirm, setConfirm)}
      />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={busy}
        >
          {t('common:cancel')}
        </Button>
        <Button
          type="submit"
          disabled={busy || pin.length < APP_PIN_MIN || pin !== confirm}
        >
          {busy && <Loader2 className="size-4 mr-2 animate-spin" />}
          {t('common:save')}
        </Button>
      </div>
    </form>
  );
}

// Android emergency-instructions editor. Gated by the NORMAL PIN (never the
// duress PIN — typing the duress PIN would trigger the duress flow). The PIN
// is verified before loading the instructions and again before saving them.
function AndroidDuressInstructionsForm({
  userId,
  onClose,
}: {
  userId: string | null;
  onClose: () => void;
}) {
  const { t } = useTranslation('account-security');
  const [pin, setPin] = useState('');
  const [unlocked, setUnlocked] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleUnlock(e: FormEvent) {
    e.preventDefault();
    if (pin.length < APP_PIN_MIN) {
      setError(t('instructions.enterNormal'));
      return;
    }
    setError('');
    setBusy(true);
    try {
      const verify = await verifyAppPin(userId, pin);
      if (!verify.ok) {
        if (await handleVerifyFailure(verify, setError)) return;
        return;
      }
      const res = await getDuressInstructions();
      setValue(res.instructions);
      setUnlocked(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t('instructions.loadFailed'),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSave() {
    setError('');
    setBusy(true);
    try {
      // Re-verify the normal PIN before persisting (re-auth before save).
      const verify = await verifyAppPin(userId, pin);
      if (!verify.ok) {
        if (await handleVerifyFailure(verify, setError)) return;
        return;
      }
      await setDuressInstructions(value);
      toast.success(t('instructions.savedToast'));
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t('instructions.saveFailed'),
      );
    } finally {
      setBusy(false);
    }
  }

  if (!unlocked) {
    return (
      <form onSubmit={handleUnlock} className="space-y-3 border-t pt-4">
        <p className="text-sm text-muted-foreground">
          {t('instructions.unlockHint')}
        </p>
        <Input
          placeholder={t('placeholders.normalPin')}
          autoFocus
          {...pinInputProps(pin, setPin)}
        />
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
          >
            {t('common:cancel')}
          </Button>
          <Button type="submit" disabled={busy || pin.length < APP_PIN_MIN}>
            {busy && <Loader2 className="size-4 mr-2 animate-spin" />}
            {t('instructions.unlock')}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="space-y-3 border-t pt-4">
      <p className="text-sm text-muted-foreground">
        {t('instructions.storedHint')}
      </p>
      <Textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        rows={6}
        placeholder={t('instructions.placeholder')}
      />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={busy}
        >
          {t('common:cancel')}
        </Button>
        <Button type="button" onClick={handleSave} disabled={busy}>
          {busy && <Loader2 className="size-4 mr-2 animate-spin" />}
          {t('common:save')}
        </Button>
      </div>
    </div>
  );
}

// ──── Biometric unlock (web/iOS) ─────────────────────────────────────

function BiometricSettings() {
  // Duress instructions are account-level: a user may configure them on
  // desktop and trigger duress on their Android phone. So the editor is shown
  // unconditionally alongside the biometric-unlock card.
  return (
    <div className="space-y-6">
      <BiometricUnlockCard />
      <WebDuressInstructionsCard />
    </div>
  );
}

function BiometricUnlockCard() {
  const { t } = useTranslation('account-security');
  const user = useAuth((s) => s.user);
  const configured = useVaultConfigured();
  // null = still detecting, true/false = settled
  const [platformAvailable, setPlatformAvailable] = useState<boolean | null>(
    null,
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!webauthnSupported()) {
        if (!cancelled) setPlatformAvailable(false);
        return;
      }
      const ok = await webauthnPlatformAvailable();
      if (!cancelled) setPlatformAvailable(ok);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSetup() {
    if (busy || !user) return;
    setBusy(true);
    try {
      const reg = await webauthnRegister({
        userId: user.id,
        userName: user.username,
        displayName: user.username,
      });
      // Some authenticators don't return PRF on `create()` — follow up
      // with an immediate assertion to derive the wrapping key.
      const prf =
        reg.prfOutput ?? (await webauthnAssertWithPRF(reg.credentialId));
      // The blob must name the device owner so password logins reuse it only
      // for this account.
      vaultPopulate({ username: user.username });
      await vaultWrapAndPersist(prf, reg.credentialId);
      toast.success(t('biometric.enabledToast'));
      notifyVaultConfigChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(t('biometric.setupFailed', { message: msg }));
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove() {
    if (busy || !configured) return;
    setBusy(true);
    try {
      // Confirm ownership before unwrapping — same effect as asking
      // for the current PIN before "Remove PIN" on Android.
      const credentialId = vaultIsConfigured()
        ? localStorage.getItem('webauthn_v1')
          ? (JSON.parse(localStorage.getItem('webauthn_v1') as string)
              .credentialId as string)
          : null
        : null;
      if (!credentialId) {
        toast.error(t('biometric.noCredential'));
        notifyVaultConfigChanged();
        return;
      }
      const prf = await webauthnAssertWithPRF(credentialId);
      await vaultRemoveBiometric(prf);
      toast.success(t('biometric.removedToast'));
      notifyVaultConfigChanged();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(t('biometric.removalFailed', { message: msg }));
    } finally {
      setBusy(false);
    }
  }

  if (platformAvailable === null) {
    return (
      <Card>
        <CardContent className="p-6 flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t('common:loading')}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <div className="space-y-1">
          <CardTitle className="text-base flex items-center gap-2">
            <Fingerprint className="size-4" />
            {t('biometric.title')}
            <StatusBadge on={configured} />
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('biometric.description')}
          </p>
          {configured && (
            <p className="text-xs text-muted-foreground">
              {t('biometric.protectedNote')}
            </p>
          )}
          {!platformAvailable && !configured && (
            <p className="text-xs text-muted-foreground">
              {t('biometric.noPlatform')}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-4">
          <div className="flex gap-2">
            {configured ? (
              <Button
                variant="destructive"
                onClick={handleRemove}
                disabled={busy}
              >
                {busy && <Loader2 className="size-4 mr-2 animate-spin" />}
                {t('biometric.remove')}
              </Button>
            ) : (
              <Button
                onClick={handleSetup}
                disabled={busy || !webauthnSupported()}
              >
                {busy && <Loader2 className="size-4 mr-2 animate-spin" />}
                {t('biometric.setUp')}
              </Button>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function DuressRemoveForm({
  userId,
  onCancel,
  onDone,
}: {
  userId: string | null;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('account-security');
  const [current, setCurrent] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (current.length < APP_PIN_MIN) {
      setError(t('duress.enterNormalToAuthorize'));
      return;
    }
    setError('');
    setBusy(true);
    try {
      // Authorize removal with the NORMAL PIN (not the duress PIN —
      // typing the duress PIN would trigger the duress flow itself).
      const verify = await verifyAppPin(userId, current);
      if (!verify.ok) {
        if (await handleVerifyFailure(verify, setError)) return;
        return;
      }
      await nativeClearDuressPin(userId);
      toast.success(t('duress.removedToast'));
      onDone();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 border-t pt-4">
      <p className="text-sm text-muted-foreground">{t('duress.removeHint')}</p>
      <Input
        placeholder={t('placeholders.normalPin')}
        autoFocus
        {...pinInputProps(current, setCurrent)}
      />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={busy}
        >
          {t('common:cancel')}
        </Button>
        <Button
          type="submit"
          variant="destructive"
          disabled={busy || current.length < APP_PIN_MIN}
        >
          {busy && <Loader2 className="size-4 mr-2 animate-spin" />}
          {t('duress.removeButton')}
        </Button>
      </div>
    </form>
  );
}

// ──── Duress instructions (web/iOS) ──────────────────────────────────

// Dedicated, always-visible card for editing the emergency instructions the
// main agent follows when the duress PIN is entered. The duress PIN itself is
// Android-only, but the instructions are account-level, so they're editable
// from any platform. Load and save are each gated by a biometric/WebAuthn
// re-auth (a fresh assertion against the configured credential).
function WebDuressInstructionsCard() {
  const { t } = useTranslation('account-security');
  const biometricConfigured = useVaultConfigured();
  const [mode, setMode] = useState<'idle' | 'edit'>('idle');
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function reauth(): Promise<boolean> {
    const credentialId = vaultGetCredentialId();
    if (!credentialId) {
      setError(t('instructions.needBiometric'));
      return false;
    }
    try {
      await webauthnAssertWithPRF(credentialId);
      return true;
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t('instructions.authFailed'),
      );
      return false;
    }
  }

  async function handleManage() {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      if (!(await reauth())) return;
      const res = await getDuressInstructions();
      setValue(res.instructions);
      setMode('edit');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t('instructions.loadFailed'),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSave() {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      if (!(await reauth())) return;
      await setDuressInstructions(value);
      toast.success(t('instructions.savedToast'));
      setMode('idle');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t('instructions.saveFailed'),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardContent className="p-6 space-y-4">
        <div className="space-y-1">
          <CardTitle className="text-base flex items-center gap-2">
            <ShieldAlert className="size-4" />
            {t('instructions.title')}
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('instructions.description')}
          </p>
          {!biometricConfigured && (
            <p className="text-xs text-muted-foreground">
              {t('instructions.needBiometric')}
            </p>
          )}
        </div>

        {mode === 'idle' && (
          <div className="flex items-center justify-end gap-2">
            {error && (
              <p className="text-sm text-destructive mr-auto">{error}</p>
            )}
            <Button
              onClick={handleManage}
              disabled={busy || !biometricConfigured}
            >
              {busy && <Loader2 className="size-4 mr-2 animate-spin" />}
              {t('instructions.manage')}
            </Button>
          </div>
        )}

        {mode === 'edit' && (
          <div className="space-y-3 border-t pt-4">
            <Textarea
              value={value}
              onChange={(e) => setValue(e.target.value)}
              rows={6}
              placeholder={t('instructions.placeholder')}
            />
            {error && <p className="text-sm text-destructive">{error}</p>}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setMode('idle')}
                disabled={busy}
              >
                {t('common:cancel')}
              </Button>
              <Button type="button" onClick={handleSave} disabled={busy}>
                {busy && <Loader2 className="size-4 mr-2 animate-spin" />}
                {t('common:save')}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
