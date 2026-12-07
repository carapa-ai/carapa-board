import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { RefreshCw, UserCheck, UserMinus } from 'lucide-react';
import {
  cancelAccountDeletionRequest,
  requestAccountDeletion,
} from '@/lib/api';
import { refreshAuthUser, useAuth } from '@/lib/auth';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/**
 * Account → Security card for the self-service deletion flow: request account
 * deletion (via the confirm dialog) or, while a request is pending, withdraw
 * it.
 */
export function AccountDeletionCard() {
  const { t } = useTranslation('account-security');
  const pending = useAuth((s) => !!s.user?.deletionRequestedAt);
  const [requestOpen, setRequestOpen] = useState(false);

  const requestMutation = useMutation({
    mutationFn: requestAccountDeletion,
    onSuccess: async () => {
      setRequestOpen(false);
      await refreshAuthUser();
      toast.success(t('deletion.requested'));
    },
    onError: (err: Error) => toast.error(err.message),
  });
  const cancelMutation = useMutation({
    mutationFn: cancelAccountDeletionRequest,
    onSuccess: async () => {
      await refreshAuthUser();
      toast.success(t('deletion.cancelled'));
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <Card className="border-destructive/40">
      <CardContent className="p-6 space-y-4">
        <div className="space-y-1">
          <CardTitle className="text-base flex items-center gap-2">
            <UserMinus className="size-4 text-destructive" />
            {t('deletion.title')}
            {pending && (
              <Badge className="text-[10px] px-1.5 py-0 bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-900/50 dark:text-amber-300 dark:border-amber-800">
                {t('deletion.pendingBadge')}
              </Badge>
            )}
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {t('deletion.description')}
          </p>
          {pending && (
            <p
              data-ui="account-delete-pending-status"
              className="text-sm text-muted-foreground"
            >
              {t('deletion.pendingStatus')}
            </p>
          )}
        </div>

        {pending ? (
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              data-ui="account-delete-cancel"
              disabled={cancelMutation.isPending}
              onClick={() => cancelMutation.mutate()}
            >
              {cancelMutation.isPending && (
                <RefreshCw className="size-3.5 mr-1 animate-spin" />
              )}
              <UserCheck className="size-3.5 mr-1" />
              {t('deletion.cancel')}
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Button
              variant="destructive"
              size="sm"
              data-ui="account-delete-request"
              onClick={() => setRequestOpen(true)}
            >
              <UserMinus className="size-3.5 mr-1" />
              {t('deletion.request')}
            </Button>
          </div>
        )}

        <Dialog open={requestOpen} onOpenChange={setRequestOpen}>
          <DialogContent
            data-ui="account-delete-request-dialog"
            className="sm:max-w-[440px]"
          >
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <UserMinus className="size-4 text-destructive" />
                {t('deletion.title')}
              </DialogTitle>
              <DialogDescription>
                {t('deletion.confirmDescription')}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={() => setRequestOpen(false)}>
                {t('common:cancel')}
              </Button>
              <Button
                variant="destructive"
                disabled={requestMutation.isPending}
                onClick={() => requestMutation.mutate()}
              >
                {requestMutation.isPending && (
                  <RefreshCw className="size-4 animate-spin mr-1.5" />
                )}
                {t('deletion.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
