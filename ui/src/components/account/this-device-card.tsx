import { useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { uiLocale } from '@/lib/i18n';
import { Check, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Select, SelectItem } from '@/components/ui/select';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  deleteLocalModel,
  downloadLocalModel,
  getLocalTranscriptionStatus,
  localTranscriptionAvailable,
  onLocalTranscriptionStatus,
  prepareLocalTranscription,
  selectLocalEngine,
  selectLocalModel,
  setLocalTranscriptionEnabled,
  type LocalModelEntry,
  type LocalRecognizerEntry,
  type LocalTranscriptionEngine,
  type LocalTranscriptionStatus,
} from '@/lib/local-transcription';
import {
  deviceTtsAvailable,
  getDeviceTtsStatus,
  selectDeviceTtsEngine,
  selectDeviceTtsVoice,
  setDeviceTtsEnabled,
  type DeviceTtsStatus,
} from '@/lib/device-tts';

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

type Translate = TFunction<'account-devices'>;

/** The engine in use, named first so it is clear which one transcribes. */
function summary(status: LocalTranscriptionStatus, t: Translate): string {
  const error = status.error ?? t('thisDevice.unknownError');
  if (status.enabled && status.engine === 'system') {
    const recognizer =
      status.recognizers?.find((entry) => entry.selected)?.label ??
      t('thisDevice.stt.systemFallback');
    if (status.state === 'ready') {
      return t('thisDevice.stt.systemReady', { recognizer });
    }
    if (status.state !== 'unsupported' && status.state !== 'disabled') {
      return t('thisDevice.stt.systemUnavailable', { error });
    }
  }
  if (status.enabled && status.state !== 'unsupported') {
    const model = status.model.label.replace(/\s*\(.*\)$/, '');
    switch (status.state) {
      case 'failed':
        return t('thisDevice.stt.modelFailed', { model, error });
      case 'missing':
        return t('thisDevice.stt.modelMissing', { model });
      default:
        return t('thisDevice.stt.modelReady', { model });
    }
  }
  switch (status.state) {
    case 'unsupported':
      return status.error ?? t('thisDevice.stt.unsupported');
    case 'disabled':
      return t('thisDevice.stt.off');
    case 'failed':
      return t('thisDevice.stt.selectedModelFailed', { error });
    case 'missing':
      return t('thisDevice.stt.selectedModelMissing');
    default:
      return t('thisDevice.stt.on');
  }
}

function modelState(model: LocalModelEntry, t: Translate): string {
  if (model.phase === 'downloading') {
    return t('thisDevice.stt.downloading', {
      percent: Math.floor((model.progress ?? 0) * 100),
    });
  }
  if (model.phase === 'verifying') return t('thisDevice.stt.verifying');
  if (model.phase === 'loading') return t('thisDevice.stt.loading');
  if (model.error) return t('thisDevice.stt.failed');
  if (model.loaded) return t('thisDevice.stt.active');
  return model.installed
    ? t('thisDevice.stt.downloaded')
    : t('thisDevice.stt.notDownloaded');
}

function engineLabel(engine: LocalTranscriptionEngine, t: Translate): string {
  return engine === 'whisper'
    ? t('thisDevice.stt.engineWhisper')
    : t('thisDevice.stt.engineSystem');
}

function speechSummary(status: DeviceTtsStatus, t: Translate): string {
  const error = status.error ?? t('thisDevice.unknownError');
  switch (status.state) {
    case 'unsupported':
      return status.error ?? t('thisDevice.tts.unsupported');
    case 'disabled':
      return t('thisDevice.tts.off');
    case 'fallback':
      return t('thisDevice.tts.fallback', { error });
    case 'failed':
      return status.enabled
        ? t('thisDevice.tts.failedOn', { error })
        : t('thisDevice.tts.failedOff', { error });
    default:
      return t('thisDevice.tts.on');
  }
}

const ENGINES: LocalTranscriptionEngine[] = ['whisper', 'system'];

function baseLanguage(tag: string): string {
  return tag.toLowerCase().split('-')[0]!;
}

function languageName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames(locale, { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Runs a setting change; failures surface as a toast. */
async function applyChange<V>(
  action: () => Promise<V>,
  failure: string,
  setBusy: (busy: boolean) => void,
  apply: (value: V) => void,
  t: Translate,
): Promise<boolean> {
  setBusy(true);
  try {
    apply(await action());
    return true;
  } catch (error) {
    toast.error(
      t('thisDevice.failureWithMessage', {
        failure,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  } finally {
    setBusy(false);
  }
}

/** Settings that live on this device only; rendered in the Android app. */
export function ThisDeviceCard() {
  const { t, i18n } = useTranslation('account-devices');
  const [status, setStatus] = useState<LocalTranscriptionStatus | null>(null);
  const [speech, setSpeech] = useState<DeviceTtsStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [speechBusy, setSpeechBusy] = useState(false);
  const [voiceLanguage, setVoiceLanguage] = useState<string | null>(null);
  useEffect(() => {
    if (!localTranscriptionAvailable()) return;
    let active = true;
    let unsubscribe: (() => void) | null = null;
    void getLocalTranscriptionStatus().then((initial) => {
      if (!active || !initial) return;
      setStatus(initial);
      unsubscribe = onLocalTranscriptionStatus((next) => {
        if (active) setStatus(next);
      });
    });
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    if (!deviceTtsAvailable()) return;
    let active = true;
    void getDeviceTtsStatus().then((initial) => {
      if (active && initial) setSpeech(initial);
    });
    return () => {
      active = false;
    };
  }, []);

  const voiceLanguages = useMemo(() => {
    const codes = [
      ...new Set((speech?.voices ?? []).map((v) => baseLanguage(v.language))),
    ];
    return codes
      .map((code) => ({ code, label: languageName(code, uiLocale()) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    // uiLocale() follows i18n.resolvedLanguage.
  }, [speech?.voices, i18n.resolvedLanguage]);

  if (!status && !speech) return null;

  const shownLanguage =
    voiceLanguage ??
    [
      baseLanguage(navigator.language || 'en'),
      'ro',
      'en',
      voiceLanguages[0]?.code,
    ].find((code) => code && voiceLanguages.some((l) => l.code === code)) ??
    null;

  const refresh = async () => {
    const latest = await getLocalTranscriptionStatus();
    if (latest) setStatus(latest);
  };

  const run = (
    action: () => Promise<LocalTranscriptionStatus>,
    failure: string,
  ) => applyChange(action, failure, setBusy, setStatus, t);

  const runSpeech = (action: () => Promise<DeviceTtsStatus>, failure: string) =>
    applyChange(action, failure, setSpeechBusy, setSpeech, t);

  /** Downloads and loads the selected model in the background. */
  const prepare = async () => {
    const result = await prepareLocalTranscription();
    if (!result.ok && result.code !== 'cancelled') {
      toast.error(
        t('thisDevice.stt.modelUnavailable', { message: result.message }),
      );
    }
    await refresh();
  };

  const toggle = async () => {
    if (!status) return;
    const enable = !status.enabled;
    if (
      (await run(
        () => setLocalTranscriptionEnabled(enable),
        t('thisDevice.settingFailed'),
      )) &&
      enable
    ) {
      void prepare();
    }
  };

  const use = async (model: LocalModelEntry) => {
    if (
      (await run(
        () => selectLocalModel(model.id),
        t('thisDevice.stt.selectModelFailed'),
      )) &&
      status?.enabled
    ) {
      void prepare();
    }
  };

  const useEngine = async (
    engine: LocalTranscriptionEngine,
    recognizer?: LocalRecognizerEntry,
  ) => {
    if (
      (await run(
        () => selectLocalEngine(engine, recognizer?.id),
        t('thisDevice.stt.selectEngineFailed'),
      )) &&
      engine === 'whisper' &&
      status?.enabled
    ) {
      void prepare();
    }
  };

  const download = (model: LocalModelEntry) => {
    void downloadLocalModel(model.id)
      .then(setStatus)
      .catch((error) => {
        if ((error as { code?: string }).code !== 'CANCELLED') {
          toast.error(
            t('thisDevice.stt.downloadFailed', { message: error.message }),
          );
        }
        return refresh();
      });
  };

  const engine = status?.engine ?? 'whisper';
  const engineChoices = status?.engines ? ENGINES : [];
  const anyEngineSupported = engineChoices.some(
    (choice) => !status?.engines?.[choice]?.unsupported,
  );
  const shownVoices = (speech?.voices ?? []).filter(
    (voice) => baseLanguage(voice.language) === shownLanguage,
  );

  return (
    <Card data-ui="account-this-device">
      <CardContent className="p-6 space-y-4">
        <div className="space-y-1">
          <CardTitle className="text-base">{t('thisDevice.title')}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('thisDevice.description')}
          </p>
        </div>

        {status && (
          <section className="space-y-3" data-ui="account-local-transcription">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium">
                  {t('thisDevice.stt.title')}
                </p>
                <p
                  className="text-sm text-muted-foreground"
                  data-ui="account-local-transcription-status"
                  data-state={status.state}
                >
                  {summary(status, t)}
                </p>
              </div>
              {status.state !== 'unsupported' && (
                <Button
                  data-ui="account-local-transcription-toggle"
                  variant={status.enabled ? 'outline' : 'default'}
                  disabled={busy}
                  onClick={() => void toggle()}
                >
                  {busy && <Loader2 className="mr-2 size-4 animate-spin" />}
                  {status.enabled
                    ? t('thisDevice.turnOff')
                    : t('thisDevice.turnOn')}
                </Button>
              )}
            </div>

            {anyEngineSupported && (
              <div
                className="flex flex-wrap items-center gap-2"
                data-ui="account-local-transcription-engine"
                data-engine={engine}
              >
                <span
                  className="text-sm text-muted-foreground"
                  id="account-local-transcription-engine-label"
                >
                  {t('thisDevice.stt.engine')}
                </span>
                <div
                  className="flex flex-wrap gap-2"
                  role="radiogroup"
                  aria-labelledby="account-local-transcription-engine-label"
                >
                  {engineChoices.map((choice) => {
                    const unsupported = status.engines?.[choice]?.unsupported;
                    const active = engine === choice;
                    return (
                      <Button
                        key={choice}
                        size="sm"
                        role="radio"
                        aria-checked={active}
                        variant={active ? 'default' : 'outline'}
                        data-engine-option={choice}
                        data-active={active}
                        title={unsupported ?? undefined}
                        disabled={busy || !!unsupported}
                        onClick={() => {
                          if (!active) void useEngine(choice);
                        }}
                      >
                        {active && <Check className="mr-1 size-4" />}
                        {engineLabel(choice, t)}
                      </Button>
                    );
                  })}
                </div>
              </div>
            )}

            {engine === 'system' && status.state !== 'unsupported' && (
              <ul className="divide-y divide-border rounded-md border">
                {(status.recognizers ?? []).map((recognizer) => (
                  <li
                    key={recognizer.id}
                    data-ui="account-local-recognizer"
                    data-recognizer-id={recognizer.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm">{recognizer.label}</span>
                        {recognizer.selected && (
                          <Badge variant="secondary">
                            {t('thisDevice.selected')}
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground break-all">
                        {recognizer.isDefault
                          ? `${t('thisDevice.systemDefault')} · `
                          : ''}
                        {recognizer.id.split('/')[0]}
                      </p>
                    </div>
                    {!recognizer.selected && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void useEngine('system', recognizer)}
                      >
                        {t('thisDevice.use')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {engine === 'whisper' && status.state !== 'unsupported' && (
              <ul className="divide-y divide-border rounded-md border">
                {status.models.map((model) => {
                  const working = !!model.phase;
                  return (
                    <li
                      key={model.id}
                      data-ui="account-local-model"
                      data-model-id={model.id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm">{model.label}</span>
                          {model.selected && (
                            <Badge variant="secondary">
                              {t('thisDevice.selected')}
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {megabytes(model.sizeBytes)} · {modelState(model, t)}
                          {model.error ? ` · ${model.error}` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {!model.selected && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => void use(model)}
                          >
                            {t('thisDevice.use')}
                          </Button>
                        )}
                        {!model.installed && !working && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => download(model)}
                          >
                            {t('thisDevice.stt.download')}
                          </Button>
                        )}
                        {(model.installed || model.phase === 'downloading') && (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() =>
                              void run(
                                () => deleteLocalModel(model.id),
                                t('thisDevice.stt.deleteModelFailed'),
                              )
                            }
                          >
                            {model.phase === 'downloading'
                              ? t('common:cancel')
                              : t('common:delete')}
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {speech && (
          <section className="space-y-3" data-ui="account-local-speech">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm font-medium">
                  {t('thisDevice.tts.title')}
                </p>
                <p
                  className="text-sm text-muted-foreground"
                  data-ui="account-local-speech-status"
                  data-state={speech.state}
                >
                  {speechSummary(speech, t)}
                </p>
              </div>
              {speech.state !== 'unsupported' && (
                <Button
                  data-ui="account-local-speech-toggle"
                  variant={speech.enabled ? 'outline' : 'default'}
                  disabled={speechBusy}
                  onClick={() =>
                    void runSpeech(
                      () => setDeviceTtsEnabled(!speech.enabled),
                      t('thisDevice.settingFailed'),
                    )
                  }
                >
                  {speechBusy && (
                    <Loader2 className="mr-2 size-4 animate-spin" />
                  )}
                  {speech.enabled
                    ? t('thisDevice.turnOff')
                    : t('thisDevice.turnOn')}
                </Button>
              )}
            </div>

            {speech.engines.length > 0 && (
              <ul className="divide-y divide-border rounded-md border">
                {speech.engines.map((engine) => (
                  <li
                    key={engine.id}
                    data-ui="account-local-speech-engine"
                    data-engine-id={engine.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm">{engine.label}</span>
                        {engine.selected && (
                          <Badge variant="secondary">
                            {t('thisDevice.selected')}
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground break-all">
                        {engine.isDefault
                          ? `${t('thisDevice.systemDefault')} · `
                          : ''}
                        {engine.id}
                      </p>
                    </div>
                    {!engine.selected && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={speechBusy}
                        onClick={() =>
                          void runSpeech(
                            () => selectDeviceTtsEngine(engine.id),
                            t('thisDevice.tts.selectEngineFailed'),
                          )
                        }
                      >
                        {t('thisDevice.use')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {voiceLanguages.length > 0 && shownLanguage && (
              <div className="space-y-2">
                <label className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-muted-foreground">
                    {t('thisDevice.tts.voicesFor')}
                  </span>
                  <Select
                    data-ui="account-local-speech-language"
                    value={shownLanguage}
                    onValueChange={(nextValue) => setVoiceLanguage(nextValue)}
                  >
                    {voiceLanguages.map((language) => (
                      <SelectItem key={language.code} value={language.code}>
                        {language.label}
                      </SelectItem>
                    ))}
                  </Select>
                </label>
                {!shownVoices.some((voice) => voice.selected) && (
                  <p className="text-xs text-muted-foreground">
                    {t('thisDevice.tts.defaultVoiceHint')}
                  </p>
                )}
                <ul className="divide-y divide-border rounded-md border">
                  {shownVoices.map((voice) => (
                    <li
                      key={voice.id}
                      data-ui="account-local-speech-voice"
                      data-voice-id={voice.id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3"
                    >
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        <span className="text-sm break-all">{voice.label}</span>
                        {voice.selected && (
                          <Badge variant="secondary">
                            {t('thisDevice.selected')}
                          </Badge>
                        )}
                      </div>
                      {!voice.selected && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={speechBusy}
                          onClick={() =>
                            void runSpeech(
                              () =>
                                selectDeviceTtsVoice(voice.language, voice.id),
                              t('thisDevice.tts.selectVoiceFailed'),
                            )
                          }
                        >
                          {t('thisDevice.use')}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}
      </CardContent>
    </Card>
  );
}
