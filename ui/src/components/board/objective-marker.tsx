import { Target } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ObjectiveStatus } from '@/types';

interface ObjectiveMarkerProps {
  objectiveId?: string | null;
  objectiveTitle?: string;
  objectiveStatus?: ObjectiveStatus;
}

/** Compact ownership marker shared by task and automation cards. */
export function ObjectiveMarker({
  objectiveId,
  objectiveTitle,
  objectiveStatus,
}: ObjectiveMarkerProps) {
  const { t } = useTranslation('board');

  if (!objectiveId) return null;

  // The queue only auto-starts tasks of an active objective.
  const held = objectiveStatus !== undefined && objectiveStatus !== 'active';
  const label = objectiveTitle || objectiveId;

  return (
    <span
      className={`inline-flex flex-shrink-0 ${held ? 'text-amber-600 dark:text-amber-500' : 'text-cyan-600 dark:text-cyan-500'}`}
      title={
        held
          ? t('card.objective.heldTooltip', { label, status: objectiveStatus })
          : label
      }
      aria-label={
        held
          ? t('card.objective.ariaHeld', { label, status: objectiveStatus })
          : t('card.objective.aria', { label })
      }
      data-ui="objective-marker"
      data-objective-held={held ? 'true' : undefined}
    >
      <Target className="size-3.5" />
    </span>
  );
}
