import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  chooseAccountAvatar,
  fetchAccountAvatarGeneration,
  fetchAccountPreferences,
  generateAccountAvatar,
  updateAccountPreferences,
  uploadAccountAvatar,
} from '@/lib/api';
import { Select, SelectItem } from '@/components/ui/select';
import { refreshAuthUser, useAuth } from '@/lib/auth';
import type { AccountPreferences, AccountProfile } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import { SecureImage } from '@/components/secure-image';
import {
  ChevronDown,
  ChevronUp,
  ImagePlus,
  Loader2,
  Sparkles,
  Upload,
  UserRound,
} from 'lucide-react';
import { toast } from 'sonner';
import { useSpeechLanguageOptions } from '@/components/chat/listening-language-picker';

const preferencesKey = ['preferences', 'account'] as const;
const generationKey = ['preferences', 'account', 'avatar-generation'] as const;

interface PreferencesCardProps {
  /**
   * Which part of the card to render: the profile (display name & avatar), the
   * chat preferences, or both (the default, kept for existing callers).
   * Each section saves only its own fields.
   */
  section?: 'all' | 'profile' | 'chat';
  /** Reports whether the rendered section currently has unsaved edits. */
  onDirtyChange?: (dirty: boolean) => void;
}

export function PreferencesCard({
  section = 'all',
  onDirtyChange,
}: PreferencesCardProps) {
  const { t } = useTranslation('account-preferences');
  const queryClient = useQueryClient();
  const user = useAuth((state) => state.user);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: preferencesKey,
    queryFn: fetchAccountPreferences,
    staleTime: Infinity,
  });
  const generation = useQuery({
    queryKey: generationKey,
    queryFn: fetchAccountAvatarGeneration,
    refetchInterval: (query) =>
      query.state.data?.status === 'running' ? 2_000 : false,
  });
  const [content, setContent] = useState('');
  const [baseline, setBaseline] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [displayNameBaseline, setDisplayNameBaseline] = useState('');
  const [avatarPrompt, setAvatarPrompt] = useState('');
  const [avatarEditorOpen, setAvatarEditorOpen] = useState(false);
  const avatarFileInputRef = useRef<HTMLInputElement>(null);
  const [dictationLanguage, setDictationLanguage] = useState<string | null>(
    null,
  );
  const [languageBaseline, setLanguageBaseline] = useState<string | null>(null);
  const languageOptions = useSpeechLanguageOptions(t('chat.operatorDefault'));

  // Latest rendered baselines, read by the sync effect below so it does not
  // need the current values as dependencies.
  const baselinesRef = useRef({
    content: baseline,
    displayName: displayNameBaseline,
    language: languageBaseline,
  });
  baselinesRef.current = {
    content: baseline,
    displayName: displayNameBaseline,
    language: languageBaseline,
  };

  // Server data (refetch, avatar merge) only replaces fields the user has not
  // edited: a field still equal to its baseline follows the server, an edited
  // one keeps the user's value. Baselines always track the server.
  useEffect(() => {
    const prev = baselinesRef.current;
    const nextContent = data?.content ?? '';
    const nextDisplayName = data?.displayName ?? '';
    const nextLanguage = data?.dictationLanguage ?? null;
    setContent((cur) => (cur === prev.content ? nextContent : cur));
    setBaseline(nextContent);
    setDisplayName((cur) => (cur === prev.displayName ? nextDisplayName : cur));
    setDisplayNameBaseline(nextDisplayName);
    setDictationLanguage((cur) => (cur === prev.language ? nextLanguage : cur));
    setLanguageBaseline(nextLanguage);
  }, [data]);

  const mergeProfile = async (profile: AccountProfile) => {
    queryClient.setQueryData<AccountPreferences>(preferencesKey, (current) =>
      current ? { ...current, ...profile } : undefined,
    );
    await refreshAuthUser();
  };

  const save = useMutation({
    mutationFn: (next: {
      content?: string | null;
      language?: string | null;
      displayName?: string | null;
    }) =>
      updateAccountPreferences(next.content, next.language, next.displayName),
    onSuccess: async (res) => {
      const next = res.content ?? '';
      setContent(next);
      setBaseline(next);
      const nextDisplayName = res.displayName ?? '';
      setDisplayName(nextDisplayName);
      setDisplayNameBaseline(nextDisplayName);
      const language = res.dictationLanguage ?? null;
      setDictationLanguage(language);
      setLanguageBaseline(language);
      queryClient.setQueryData(preferencesKey, res);
      await refreshAuthUser();
      toast.success(t('toast.saved'));
    },
    onError: (error: Error) => {
      toast.error(
        t('toast.saveFailed', {
          message: error.message || t('toast.unknownError'),
        }),
      );
    },
  });
  const upload = useMutation({
    mutationFn: (dataUrl: string) => uploadAccountAvatar(dataUrl),
    onSuccess: async (profile) => {
      await mergeProfile(profile);
      toast.success(t('toast.avatarUploaded'));
    },
    onError: (error: Error) =>
      toast.error(error.message || t('toast.avatarUploadFailed')),
  });
  const generate = useMutation({
    mutationFn: (mode: 'generate' | 'modify') =>
      generateAccountAvatar(avatarPrompt, mode),
    onSuccess: (state) => {
      queryClient.setQueryData(generationKey, state);
      toast.success(t('toast.generationStarted'));
    },
    onError: (error: Error) =>
      toast.error(error.message || t('avatar.generationFailed')),
  });
  const choose = useMutation({
    mutationFn: (choice: 'current' | 'candidate') =>
      chooseAccountAvatar(choice),
    onSuccess: async (profile, choice) => {
      await mergeProfile(profile);
      toast.success(
        choice === 'candidate'
          ? t('toast.newAvatarSelected')
          : t('toast.currentAvatarKept'),
      );
    },
    onError: (error: Error) =>
      toast.error(error.message || t('toast.choiceFailed')),
  });

  useEffect(() => {
    if (generation.data?.status === 'completed') {
      void queryClient.refetchQueries({
        queryKey: preferencesKey,
        type: 'active',
      });
    }
  }, [generation.data?.finishedAt, generation.data?.status, queryClient]);

  const showProfile = section !== 'chat';
  const showChat = section !== 'profile';
  const dirty =
    (showChat &&
      (content !== baseline || dictationLanguage !== languageBaseline)) ||
    (showProfile && displayName !== displayNameBaseline);
  const isGenerating =
    generate.isPending || generation.data?.status === 'running';
  // An active, failed or freshly generated avatar must never hide behind the
  // collapsed editor, so those states force it open.
  const avatarUrgent =
    isGenerating ||
    generation.data?.status === 'error' ||
    !!data?.avatarCandidateUrl;
  const showAvatarEditor = avatarEditorOpen || avatarUrgent;
  // Without loaded data the form would show blank baselines; saving from it
  // could overwrite the stored preferences.
  const loadFailed = isError && !data;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  return (
    <Card data-ui="account-profile-preferences-card">
      <CardContent className="space-y-6 p-6">
        {showProfile && (
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base">{t('identity.title')}</CardTitle>
              <Badge variant="secondary" data-ui="account-profile-scope-synced">
                {t('identity.syncedToAccount')}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              {t('identity.description')}
            </p>
          </div>
        )}

        {isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {t('common:loading')}
          </div>
        ) : loadFailed ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 p-4 text-sm"
            data-ui="account-preferences-load-error"
            role="alert"
          >
            <span className="text-destructive">{t('identity.loadFailed')}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-ui="account-preferences-retry"
              onClick={() => void refetch()}
            >
              {t('common:retry')}
            </Button>
          </div>
        ) : (
          <>
            {showProfile && (
              <section
                className="space-y-4 rounded-md border p-4"
                data-ui="account-profile-editor"
              >
                <div className="flex flex-wrap items-center gap-4">
                  <span
                    className="relative size-20 shrink-0 rounded-full bg-muted ring-1 ring-border"
                    data-ui="account-avatar-current-preview"
                  >
                    {data?.avatarUrl ? (
                      <SecureImage
                        src={data.avatarUrl}
                        alt={t('profile.avatarAlt', {
                          name:
                            displayName ||
                            user?.username ||
                            t('profile.accountFallback'),
                        })}
                        className="absolute inset-0 size-full rounded-full object-cover"
                      />
                    ) : (
                      <UserRound className="size-full p-4 text-muted-foreground" />
                    )}
                  </span>
                  <div className="min-w-64 flex-1 space-y-2">
                    <label className="block space-y-1">
                      <span className="text-sm font-medium">
                        {t('profile.displayName')}
                      </span>
                      <Input
                        data-ui="account-display-name-input"
                        value={displayName}
                        maxLength={120}
                        onChange={(event) => setDisplayName(event.target.value)}
                        placeholder={
                          user?.username || t('profile.usernamePlaceholder')
                        }
                      />
                    </label>
                    <p className="text-xs text-muted-foreground">
                      {t('profile.loginUsername', {
                        username: user?.username || t('profile.unknown'),
                      })}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-ui="account-toggle-avatar-editor"
                    aria-expanded={showAvatarEditor}
                    aria-controls="account-avatar-editor"
                    onClick={() => setAvatarEditorOpen((open) => !open)}
                  >
                    {showAvatarEditor ? (
                      <ChevronUp className="mr-2 size-4" />
                    ) : (
                      <ChevronDown className="mr-2 size-4" />
                    )}
                    {showAvatarEditor
                      ? t('avatar.hideEditor')
                      : t('avatar.changeAvatar')}
                  </Button>
                </div>

                {showAvatarEditor && (
                  <div
                    id="account-avatar-editor"
                    className="space-y-4"
                    data-ui="account-avatar-editor"
                  >
                    <label className="block space-y-1">
                      <span className="text-sm font-medium">
                        {t('avatar.promptLabel')}
                      </span>
                      <Textarea
                        data-ui="account-avatar-prompt"
                        value={avatarPrompt}
                        onChange={(event) =>
                          setAvatarPrompt(event.target.value)
                        }
                        placeholder={t('avatar.promptPlaceholder', {
                          name:
                            displayName ||
                            user?.username ||
                            t('profile.yourAccountFallback'),
                        })}
                        rows={3}
                      />
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        data-ui="account-generate-avatar"
                        disabled={isGenerating}
                        onClick={() => generate.mutate('generate')}
                      >
                        {generate.isPending &&
                        generate.variables === 'generate' ? (
                          <Loader2 className="mr-2 size-4 animate-spin" />
                        ) : (
                          <ImagePlus className="mr-2 size-4" />
                        )}
                        {t('avatar.generateNew')}
                      </Button>
                      {data?.avatarUrl && (
                        <Button
                          type="button"
                          variant="secondary"
                          data-ui="account-modify-avatar"
                          disabled={isGenerating}
                          onClick={() => generate.mutate('modify')}
                        >
                          {generate.isPending &&
                          generate.variables === 'modify' ? (
                            <Loader2 className="mr-2 size-4 animate-spin" />
                          ) : (
                            <Sparkles className="mr-2 size-4" />
                          )}
                          {t('avatar.modifyCurrent')}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        data-ui="account-upload-avatar-trigger"
                        disabled={upload.isPending}
                        onClick={() => avatarFileInputRef.current?.click()}
                      >
                        {upload.isPending ? (
                          <Loader2 className="mr-2 size-4 animate-spin" />
                        ) : (
                          <Upload className="mr-2 size-4" />
                        )}
                        {upload.isPending
                          ? t('avatar.uploading')
                          : t('avatar.upload')}
                      </Button>
                      <input
                        ref={avatarFileInputRef}
                        data-ui="account-upload-avatar"
                        className="sr-only"
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        disabled={upload.isPending}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          event.currentTarget.value = '';
                          if (!file) return;
                          const reader = new FileReader();
                          reader.onload = () =>
                            upload.mutate(String(reader.result));
                          reader.readAsDataURL(file);
                        }}
                      />
                    </div>
                  </div>
                )}

                {generation.data?.status === 'running' && (
                  <p
                    className="flex items-center text-xs text-muted-foreground"
                    data-ui="account-avatar-generation-status"
                  >
                    <Loader2 className="mr-2 size-3.5 animate-spin" />
                    {t('avatar.generationRunning')}
                  </p>
                )}
                {generation.data?.status === 'completed' && (
                  <p
                    className="text-xs text-muted-foreground"
                    data-ui="account-avatar-generation-status"
                  >
                    {t('avatar.generationCompleted')}
                  </p>
                )}
                {generation.data?.status === 'error' && (
                  <p
                    className="text-xs text-destructive"
                    data-ui="account-avatar-generation-status"
                  >
                    {generation.data.error || t('avatar.generationFailed')}
                  </p>
                )}

                {data?.avatarCandidateUrl && (
                  <div
                    className="space-y-3 rounded-md bg-muted/40 p-3"
                    data-ui="account-avatar-comparison"
                  >
                    <p className="text-sm font-medium">
                      {t('avatar.chooseTitle')}
                    </p>
                    <div className="grid max-w-xl grid-cols-2 gap-4">
                      {data.avatarUrl && (
                        <div
                          className="space-y-2"
                          data-ui="account-avatar-current"
                        >
                          <SecureImage
                            src={data.avatarUrl}
                            alt={t('avatar.currentAlt')}
                            className="aspect-square w-full rounded-md object-cover"
                          />
                          <Button
                            type="button"
                            variant="outline"
                            className="w-full"
                            disabled={choose.isPending || isGenerating}
                            onClick={() => choose.mutate('current')}
                          >
                            {t('avatar.keepCurrent')}
                          </Button>
                        </div>
                      )}
                      <div
                        className="space-y-2"
                        data-ui="account-avatar-candidate"
                      >
                        <SecureImage
                          src={data.avatarCandidateUrl}
                          alt={t('avatar.candidateAlt')}
                          className="aspect-square w-full rounded-md object-cover"
                        />
                        <Button
                          type="button"
                          className="w-full"
                          disabled={choose.isPending || isGenerating}
                          onClick={() => choose.mutate('candidate')}
                        >
                          {t('avatar.useNew')}
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </section>
            )}

            {showChat && (
              <section className="space-y-4" data-ui="account-chat-preferences">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <CardTitle className="text-base">
                      {t('chat.title')}
                    </CardTitle>
                    <Badge
                      variant="secondary"
                      data-ui="account-chat-scope-synced"
                    >
                      {t('chat.syncedToAccount')}
                    </Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {t('chat.description')}
                  </p>
                </div>
                <Textarea
                  data-ui="account-preferences-input"
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  rows={14}
                  placeholder={t('chat.placeholder')}
                />
                <label className="block space-y-2">
                  <span className="text-sm font-medium">
                    {t('chat.dictationLanguage')}
                  </span>
                  <Select
                    data-ui="account-dictation-language"
                    className="w-full"
                    value={dictationLanguage ?? ''}
                    onValueChange={(nextValue) =>
                      setDictationLanguage(nextValue || null)
                    }
                  >
                    {languageOptions.map((language) => (
                      <SelectItem key={language.code} value={language.code}>
                        {language.label}
                      </SelectItem>
                    ))}
                  </Select>
                </label>
              </section>
            )}
          </>
        )}

        {!loadFailed && (
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="outline"
              disabled={!dirty || save.isPending}
              onClick={() => {
                if (showChat) {
                  setContent(baseline);
                  setDictationLanguage(languageBaseline);
                }
                if (showProfile) setDisplayName(displayNameBaseline);
              }}
            >
              {t('actions.reset')}
            </Button>
            <Button
              data-ui="account-save-profile-preferences"
              disabled={!dirty || save.isPending}
              onClick={() =>
                save.mutate({
                  content: !showChat
                    ? undefined
                    : content === baseline
                      ? undefined
                      : content.trim() === ''
                        ? null
                        : content,
                  language: !showChat
                    ? undefined
                    : dictationLanguage === languageBaseline
                      ? undefined
                      : dictationLanguage,
                  displayName: !showProfile
                    ? undefined
                    : displayName === displayNameBaseline
                      ? undefined
                      : displayName.trim() || null,
                })
              }
            >
              {save.isPending && (
                <Loader2 className="mr-2 size-4 animate-spin" />
              )}
              {t('common:save')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
