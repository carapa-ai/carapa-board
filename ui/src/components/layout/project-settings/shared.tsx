import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import type { fetchConfig } from '@/lib/api';
import type { Project, ProjectSettings } from '@/types';

type SetProjectSettingsForm = Dispatch<SetStateAction<ProjectSettings>>;

/** Shared draft state every tab edits; saved once by the dialog shell. */
export interface FormProps {
  form: ProjectSettings;
  setForm: SetProjectSettingsForm;
}

export type AppConfig = Awaited<ReturnType<typeof fetchConfig>>;

export type ProjectSandbox = Project['effectiveSandbox'];

export const TAB_CONTENT_CLASS = 'min-w-0 px-6 py-4';

/**
 * Quiet cue for a control that saves to the server at once instead of waiting
 * for the footer Save button.
 */
export function AppliesImmediately({ className }: { className?: string }) {
  const { t } = useTranslation('project-settings');
  return (
    <span
      data-ui="project-settings-applies-immediately"
      className={cn(
        'shrink-0 rounded-sm border border-border px-1 text-[10px] font-normal leading-4 text-muted-foreground',
        className,
      )}
    >
      {t('dialog.appliesImmediately')}
    </span>
  );
}

/**
 * Heading + optional muted description above a group of related controls.
 * Consecutive sections are separated by a subtle top border.
 */
export function SettingsSection({
  name,
  title,
  description,
  appliesImmediately,
  children,
}: {
  name: string;
  title: string;
  description?: ReactNode;
  /** The section's actions save at once, outside the footer Save button. */
  appliesImmediately?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      data-ui={`project-settings-section-${name}`}
      className="space-y-4 [&:not(:first-child)]:border-t [&:not(:first-child)]:border-border [&:not(:first-child)]:pt-4"
    >
      <div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="text-sm font-semibold">{title}</h3>
          {appliesImmediately && <AppliesImmediately />}
        </div>
        {description && (
          <p className="mt-1 text-xs text-muted-foreground">{description}</p>
        )}
      </div>
      {children}
    </section>
  );
}
