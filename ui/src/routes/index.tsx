import { createFileRoute, Navigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useProjects } from '@/hooks/use-projects';
import { useStore } from '@/store';
import { useAuth } from '@/lib/auth';
import { resolveProjectMode, modeRoutePath } from '@/lib/modes';
import { selectStartProject } from '@/components/layout/project-picker';
import { NoModesAvailable } from '@/components/layout/no-modes-available';
import { QueryErrorState } from '@/components/layout/query-error-state';
import { useAppConfig } from '@/hooks/use-app-config';

function IndexPage() {
  const { t } = useTranslation('misc');
  const projectsQuery = useProjects();
  const configQuery = useAppConfig();
  const { data: projects, isLoading } = projectsQuery;
  const { data: config } = configQuery;
  const lastProjectId = useStore((s) => s.lastProjectId);
  const lastProjectUserId = useStore((s) => s.lastProjectUserId);
  const userId = useAuth((s) => s.user?.id ?? null);

  if (config === undefined && configQuery.isError) {
    return (
      <QueryErrorState
        title={t('home.configError')}
        error={configQuery.error}
        onRetry={() => void configQuery.refetch()}
        isRetrying={configQuery.isFetching}
      />
    );
  }

  if (projects === undefined && projectsQuery.isError) {
    return (
      <QueryErrorState
        title={t('home.projectsError')}
        error={projectsQuery.error}
        onRetry={() => void projectsQuery.refetch()}
        isRetrying={projectsQuery.isFetching}
      />
    );
  }

  if (isLoading || config === undefined) {
    return (
      <div className="flex-1 flex items-center justify-center text-muted-foreground">
        {t('home.loading')}
      </div>
    );
  }

  if (projects && projects.length > 0) {
    const target =
      selectStartProject(projects, lastProjectId, lastProjectUserId, userId) ??
      projects[0];
    const mode = resolveProjectMode(target, config);

    if (mode === null) {
      return <NoModesAvailable projectId={target.id} />;
    }
    return (
      <Navigate to={modeRoutePath(mode)} params={{ projectId: target.id }} />
    );
  }

  return (
    <div className="flex-1 flex items-center justify-center text-muted-foreground">
      <div className="text-center">
        <h2 className="text-xl font-semibold">{t('home.empty')}</h2>
      </div>
    </div>
  );
}

export const Route = createFileRoute('/')({
  component: IndexPage,
});
