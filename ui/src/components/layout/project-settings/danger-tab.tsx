import { Trans, useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { TabsContent } from '@/components/ui/tabs';
import { Trash2 } from 'lucide-react';
import type { useDeleteProject } from '@/hooks/use-projects';
import { TAB_CONTENT_CLASS } from './shared';

interface DangerTabProps {
  projectName: string;
  confirmDelete: boolean;
  setConfirmDelete: (confirm: boolean) => void;
  deleteMutation: ReturnType<typeof useDeleteProject>;
  handleDelete: () => void;
  canDelete: boolean;
}

export function DangerTab({
  projectName,
  confirmDelete,
  setConfirmDelete,
  deleteMutation,
  handleDelete,
  canDelete,
}: DangerTabProps) {
  const { t } = useTranslation('project-settings');
  return (
    <TabsContent
      value="danger"
      data-ui="project-settings-tab-danger"
      className={TAB_CONTENT_CLASS}
    >
      <div className="border border-destructive/30 rounded-lg p-4">
        <h3 className="text-sm font-semibold text-destructive mb-1">
          {t('danger.title')}
        </h3>
        {!confirmDelete ? (
          <div className="flex items-center justify-between gap-4">
            <p className="text-xs text-muted-foreground">
              {t('danger.description')}
              {!canDelete && (
                <span
                  data-ui="project-delete-restricted"
                  className="mt-1 block"
                >
                  {t('danger.restricted')}
                </span>
              )}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="border-destructive/50 text-destructive hover:bg-destructive hover:text-destructive-foreground flex-shrink-0"
              disabled={!canDelete}
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 className="size-3.5 mr-1.5" />
              {t('danger.delete')}
            </Button>
          </div>
        ) : (
          <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 space-y-3">
            <p className="text-sm text-destructive font-medium">
              {t('danger.confirmTitle')}
            </p>
            <p className="text-xs text-muted-foreground">
              <Trans
                i18nKey="danger.confirmBody"
                ns="project-settings"
                values={{ name: projectName }}
                components={{ strong: <strong /> }}
              />
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmDelete(false)}
                disabled={deleteMutation.isPending}
              >
                {t('common:cancel')}
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={handleDelete}
                disabled={deleteMutation.isPending}
              >
                {deleteMutation.isPending
                  ? t('danger.deleting')
                  : t('danger.confirmDelete')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </TabsContent>
  );
}
