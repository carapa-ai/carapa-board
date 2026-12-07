/**
 * Empty state shown when the URL names a project that is not in the loaded
 * project list (deleted project, renamed folder slug, mistyped bookmark).
 */

import { Link } from '@tanstack/react-router';
import { AlertTriangle } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

export function ProjectNotFound({ projectId }: { projectId: string }) {
  const { t } = useTranslation('misc');
  return (
    <div
      data-ui="project-not-found"
      data-project-id={projectId}
      className="flex-1 flex items-center justify-center p-6 text-muted-foreground"
    >
      <div className="max-w-md text-center space-y-3">
        <AlertTriangle className="size-10 mx-auto opacity-60" />
        <h2 className="text-lg font-semibold text-foreground">
          {t('projectNotFound.title')}
        </h2>
        <p className="text-sm">
          <Trans
            i18nKey="projectNotFound.body"
            ns="misc"
            values={{ projectId }}
            components={{
              code: (
                <code className="font-mono text-xs bg-muted px-1 rounded break-all" />
              ),
            }}
          />
        </p>
        <Button asChild variant="outline" size="sm">
          <Link to="/">{t('projectNotFound.back')}</Link>
        </Button>
      </div>
    </div>
  );
}
