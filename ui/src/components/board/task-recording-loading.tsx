import { Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function TaskRecordingLoading({ filename }: { filename: string }) {
  const { t } = useTranslation('board-automations');
  return (
    <div
      data-ui="task-recording-loading"
      data-recording-filename={filename}
      className="flex items-center gap-2 text-xs text-muted-foreground"
    >
      <Loader2 className="size-3.5 animate-spin" /> {t('recording.loading')}
    </div>
  );
}
