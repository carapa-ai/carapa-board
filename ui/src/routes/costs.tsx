import { useMemo, useState } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ChartNoAxesCombined, Loader2 } from 'lucide-react';
import { Select, SelectItem } from '@/components/ui/select';
import { fetchRunCostReport } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { PageHeader } from '@/components/layout/page-header';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useProjects } from '@/hooks/use-projects';
import { ProjectPicker } from '@/components/layout/project-picker';
import { uiLocale } from '@/lib/i18n';

const PROVIDERS = ['OpenAI', 'Anthropic', 'Gemini', 'Other'] as const;

function usd(value: number): string {
  return value.toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function CostReportPage() {
  const { t } = useTranslation('costs');
  const isAdmin = useAuth((state) => state.user?.role === 'admin');
  const [days, setDays] = useState(30);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [runType, setRunType] = useState<'chat' | 'task' | 'event' | null>(
    null,
  );
  const { data: projects = [] } = useProjects();
  const { data, isLoading, error } = useQuery({
    queryKey: ['reports', 'run-costs', days, projectId, runType],
    queryFn: () => fetchRunCostReport(days, projectId, runType),
    enabled: isAdmin,
  });

  const rows = useMemo(() => {
    const dates = data?.coverage.map((row) => row.date) ?? [];
    return dates.map((date) => {
      const entries = data?.daily.filter((row) => row.date === date) ?? [];
      const coverage = data?.coverage.find((row) => row.date === date);
      return {
        date,
        entries,
        total: entries.reduce((sum, row) => sum + row.costUsd, 0),
        runs: coverage?.totalRuns ?? 0,
        costedRuns: coverage?.costedRuns ?? 0,
        uncostedRuns: coverage?.uncostedRuns ?? 0,
      };
    });
  }, [data]);

  const uncosted = data?.uncosted ?? [];

  if (!isAdmin) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PageHeader title={t('title')} />
        <div className="flex flex-1 items-center justify-center text-muted-foreground">
          {t('denied')}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title={t('title')} />
      <div className="flex-1 overflow-auto p-4 md:p-6">
        <div className="mx-auto flex max-w-6xl flex-col gap-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="flex items-center gap-2 text-2xl font-semibold">
                <ChartNoAxesCombined className="size-6 text-primary" />
                {t('heading')}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">{t('intro')}</p>
            </div>
            <div className="flex flex-wrap items-end justify-end gap-2">
              <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                <span>{t('filters.project')}</span>
                <ProjectPicker
                  projects={projects}
                  value={projectId ?? ''}
                  onValueChange={(value) => setProjectId(value || null)}
                  emptyOption={{ label: t('filters.allProjects'), value: '' }}
                  className="min-w-56"
                  aria-label={t('filters.projectLabel')}
                />
              </div>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                {t('filters.type')}
                <Select
                  className="min-w-40"
                  value={runType ?? ''}
                  onValueChange={(nextValue) => {
                    const value = nextValue;
                    setRunType(
                      value === 'chat' || value === 'task' || value === 'event'
                        ? value
                        : null,
                    );
                  }}
                >
                  <SelectItem value="">{t('filters.allTypes')}</SelectItem>
                  <SelectItem value="chat">{t('filters.chat')}</SelectItem>
                  <SelectItem value="task">{t('filters.task')}</SelectItem>
                  <SelectItem value="event">{t('filters.event')}</SelectItem>
                </Select>
              </label>
              <div className="flex flex-wrap gap-1">
                {[7, 30, 90, 365].map((option) => (
                  <Button
                    key={option}
                    variant={days === option ? 'default' : 'outline'}
                    onClick={() => setDays(option)}
                  >
                    {option === 365
                      ? t('filters.year')
                      : t('filters.days', { count: option })}
                  </Button>
                ))}
              </div>
            </div>
          </div>

          {isLoading ? (
            <div className="flex h-48 items-center justify-center">
              <Loader2 className="size-6 animate-spin text-muted-foreground" />
            </div>
          ) : error ? (
            <Card>
              <CardContent className="p-6 text-destructive">
                {error instanceof Error ? error.message : t('error')}
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Card>
                  <CardContent className="p-5">
                    <div className="text-xs uppercase tracking-wide text-muted-foreground">
                      {t('summary.cost')}
                    </div>
                    <div className="mt-1 text-3xl font-semibold text-emerald-700 dark:text-emerald-400">
                      {usd(data?.totalCostUsd ?? 0)}
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-5">
                    <div className="text-xs uppercase tracking-wide text-muted-foreground">
                      {t('summary.runs')}
                    </div>
                    <div className="mt-1 text-3xl font-semibold">
                      {(data?.totalRuns ?? 0).toLocaleString()}
                    </div>
                  </CardContent>
                </Card>
              </div>

              <Card className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[720px] text-sm">
                    <thead className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-4 py-3">{t('table.day')}</th>
                        {PROVIDERS.map((provider) => (
                          <th key={provider} className="px-4 py-3 text-right">
                            {provider === 'Other' ? t('table.other') : provider}
                          </th>
                        ))}
                        <th className="px-4 py-3 text-right">
                          {t('table.total')}
                        </th>
                        <th className="px-4 py-3 text-right">
                          {t('table.runs')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.date} className="border-b last:border-0">
                          <td className="whitespace-nowrap px-4 py-3 font-medium">
                            {new Date(
                              `${row.date}T12:00:00`,
                            ).toLocaleDateString(uiLocale(), {
                              weekday: 'short',
                              year: 'numeric',
                              month: 'short',
                              day: 'numeric',
                            })}
                          </td>
                          {PROVIDERS.map((provider) => {
                            const entry = row.entries.find(
                              (item) => item.provider === provider,
                            );
                            return (
                              <td
                                key={provider}
                                className="px-4 py-3 text-right tabular-nums"
                                title={entry?.models.join(', ')}
                              >
                                {entry ? usd(entry.costUsd) : '—'}
                                {entry && (
                                  <div className="text-[11px] text-muted-foreground">
                                    {t('table.runCount', {
                                      count: entry.runCount,
                                    })}
                                  </div>
                                )}
                              </td>
                            );
                          })}
                          <td className="px-4 py-3 text-right font-semibold tabular-nums">
                            {usd(row.total)}
                          </td>
                          <td
                            className="px-4 py-3 text-right tabular-nums"
                            title={
                              row.uncostedRuns > 0
                                ? t('table.pricedAndUnpriced', {
                                    priced: row.costedRuns,
                                    count: row.uncostedRuns,
                                  })
                                : t('table.pricedOnly', {
                                    count: row.costedRuns,
                                  })
                            }
                          >
                            {row.runs}
                            {row.uncostedRuns > 0 && (
                              <div className="text-[11px] text-amber-700 dark:text-amber-400">
                                {t('table.unpriced', {
                                  count: row.uncostedRuns,
                                })}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                      {rows.length === 0 && (
                        <tr>
                          <td
                            colSpan={7}
                            className="px-4 py-12 text-center text-muted-foreground"
                          >
                            {t('table.empty')}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </Card>
              {uncosted.length > 0 && (
                <Card className="overflow-hidden" data-ui="costs-unpriced-runs">
                  <div className="border-b px-4 py-3 text-sm font-medium">
                    {t('unpriced.title')}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[720px] text-sm">
                      <thead className="border-b bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                        <tr>
                          <th className="px-4 py-3">{t('table.day')}</th>
                          <th className="px-4 py-3 text-right">
                            {t('table.runs')}
                          </th>
                          <th className="px-4 py-3">{t('unpriced.source')}</th>
                          <th className="px-4 py-3">
                            {t('unpriced.agentModel')}
                          </th>
                          <th className="px-4 py-3">{t('unpriced.stage')}</th>
                          <th className="px-4 py-3">{t('unpriced.status')}</th>
                          <th className="px-4 py-3">{t('unpriced.reason')}</th>
                          <th className="px-4 py-3">
                            {t('unpriced.examples')}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {uncosted.map((group, index) => (
                          <tr
                            key={`${group.date}-${index}`}
                            className="border-b align-top last:border-0"
                            data-ui="costs-unpriced-run-group"
                          >
                            <td className="whitespace-nowrap px-4 py-3">
                              {group.date}
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums">
                              {group.count}
                            </td>
                            <td className="px-4 py-3 capitalize">
                              {t(`source.${group.source}`, {
                                defaultValue: group.source,
                              })}
                            </td>
                            <td className="px-4 py-3">
                              {group.agentName ?? '—'}
                              <div className="text-[11px] text-muted-foreground">
                                {group.model ?? t('unpriced.noModel')}
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              {group.stage
                                ? t(`stage.${group.stage}`, {
                                    defaultValue: group.stage,
                                  })
                                : '—'}
                            </td>
                            <td className="px-4 py-3">
                              {group.status
                                ? t(`status.${group.status}`, {
                                    defaultValue: group.status,
                                  })
                                : '—'}
                            </td>
                            <td className="px-4 py-3 text-amber-700 dark:text-amber-400">
                              {t(`reason.${group.reason}`, {
                                defaultValue: group.reason,
                              })}
                            </td>
                            <td className="px-4 py-3 font-mono text-[11px] text-muted-foreground">
                              {group.examples.map((example) => (
                                <div key={example.id} className="break-all">
                                  {group.source === 'task' &&
                                  example.groupFolder ? (
                                    <Link
                                      to="/board/$projectId"
                                      params={{
                                        projectId: example.groupFolder,
                                      }}
                                      search={{ taskId: example.id }}
                                      className="underline hover:text-foreground"
                                    >
                                      {example.id}
                                    </Link>
                                  ) : (
                                    example.id
                                  )}
                                </div>
                              ))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              )}
              <p className="text-xs text-muted-foreground">{t('footnote')}</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export const Route = createFileRoute('/costs')({
  component: CostReportPage,
});
