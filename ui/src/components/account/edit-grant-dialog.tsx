import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Select, SelectItem } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { OAuthTargetsField } from '@/components/oauth/oauth-targets-field';
import {
  fetchOAuthGrantChoices,
  updateOAuthGrant,
  type OAuthGrant,
  type OAuthGrantChoices,
  type OAuthGrantEntry,
} from '@/lib/api';
import { uiLocale } from '@/lib/i18n';

const KEEP_EXPIRY = 'keep';

const SELECT_CLASS = 'w-full';

function EditGrantForm({
  grant,
  choices,
  onClose,
  onSaved,
}: {
  grant: OAuthGrant;
  choices: OAuthGrantChoices;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation('account-preferences');
  const grantable = new Map(choices.targets.map((t) => [t.folder, t]));
  // Projects the owner can no longer grant are dropped from the editable list
  // and write narrows to read where the owner is now a viewer; the server
  // refuses both and token use already ignores them.
  const [selection, setSelection] = useState<OAuthGrantEntry[]>(() =>
    grant.targets.flatMap(({ kind, folder, access }) => {
      const option = grantable.get(folder);
      if (!option) return [];
      return [
        { kind, folder, access: option.canWrite ? access : ('read' as const) },
      ];
    }),
  );
  const unavailable = grant.targets.length - selection.length;
  const [expiry, setExpiry] = useState(KEEP_EXPIRY);

  const save = useMutation({
    mutationFn: () =>
      updateOAuthGrant(grant.id, {
        targets: selection,
        ...(expiry !== KEEP_EXPIRY && { days: Number(expiry) }),
      }),
    onSuccess: () => {
      toast.success(t('editGrant.saved'));
      onSaved();
    },
  });

  return (
    <>
      <div className="min-w-0 space-y-4">
        <div className="space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">
            {t('editGrant.projects')}
          </span>
          <OAuthTargetsField
            options={choices.targets}
            value={selection}
            onChange={setSelection}
            disabled={save.isPending}
          />
          {unavailable > 0 && (
            <p
              data-ui="edit-grant-unavailable"
              className="text-xs text-muted-foreground"
            >
              {t('editGrant.unavailable', { count: unavailable })}
            </p>
          )}
        </div>

        <label className="block space-y-1 text-sm">
          <span className="text-xs text-muted-foreground">
            {t('editGrant.expires')}
          </span>
          <Select
            className={SELECT_CLASS}
            value={expiry}
            disabled={save.isPending}
            onValueChange={(nextValue) => setExpiry(nextValue)}
          >
            <SelectItem value={KEEP_EXPIRY}>
              {t('editGrant.keepCurrent', {
                date: new Date(grant.expiresAt).toLocaleString(uiLocale()),
              })}
            </SelectItem>
            {choices.days.map((d) => (
              <SelectItem key={d} value={String(d)}>
                {t('editGrant.fromNow', {
                  duration: t('editGrant.days', { count: d }),
                })}
              </SelectItem>
            ))}
          </Select>
        </label>

        {save.error && (
          <p role="alert" className="text-sm text-destructive">
            {save.error.message}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          {t('editGrant.confirmNote')}
        </p>
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={save.isPending} onClick={onClose}>
          {t('common:cancel')}
        </Button>
        <Button
          disabled={save.isPending || selection.length === 0}
          onClick={() => save.mutate()}
        >
          {save.isPending && <Loader2 className="size-4 animate-spin" />}
          {t('editGrant.saveChanges')}
        </Button>
      </DialogFooter>
    </>
  );
}

export function EditGrantDialog({
  grant,
  onClose,
  onSaved,
}: {
  grant: OAuthGrant | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation('account-preferences');
  const { data, error, isLoading } = useQuery({
    queryKey: ['oauth', 'grant-choices'],
    queryFn: fetchOAuthGrantChoices,
    enabled: !!grant,
    staleTime: 0,
  });

  return (
    <Dialog open={!!grant} onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-ui="edit-grant-dialog">
        <DialogHeader>
          <DialogTitle>
            {t('editGrant.title', { name: grant?.clientName ?? '' })}
          </DialogTitle>
          <DialogDescription>{t('editGrant.description')}</DialogDescription>
        </DialogHeader>
        {grant &&
          (isLoading ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {t('editGrant.loadingProjects')}
            </p>
          ) : error || !data ? (
            <p role="alert" className="text-sm text-destructive">
              {t('editGrant.loadFailed', {
                message: error?.message ?? t('editGrant.unknownError'),
              })}
            </p>
          ) : (
            <EditGrantForm
              key={grant.id}
              grant={grant}
              choices={data}
              onClose={onClose}
              onSaved={onSaved}
            />
          ))}
      </DialogContent>
    </Dialog>
  );
}
