import { useEffect, useState, type ReactNode } from 'react';
import { Check, Loader2, X } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  decideProposal,
  getProposal,
  type MergeApproval,
  type Proposal,
  type ProposalActionPreview,
} from '@/lib/api';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { uiLocale } from '@/lib/i18n';

/** How often a card re-reads a proposal that another request is applying. */
const APPLYING_POLL_MS = 1500;

type T = TFunction<'objectives'>;

const ACTION_LABELS: Record<
  ProposalActionPreview['actionType'],
  (
    t: T,
    kind: Proposal['kind'],
    preview: ProposalActionPreview,
    prompt: Proposal['prompt'],
  ) => string
> = {
  write_item: (t, kind) =>
    kind === 'skill'
      ? t('proposal.action.replaceSkill')
      : t('proposal.action.replaceRule'),
  delete_item: (t, kind) =>
    kind === 'skill'
      ? t('proposal.action.deleteSkill')
      : t('proposal.action.deleteRule'),
  mark_local: (t) => t('proposal.action.markLocal'),
  none: (t) => t('proposal.action.none'),
  merge_task: (t) => t('proposal.action.mergeTask'),
  set_prompt: (t, _kind, preview, prompt) =>
    preview.files[0]?.change === 'removed'
      ? t('proposal.action.removePrompt')
      : t('proposal.action.replacePrompt', { type: prompt?.promptType }),
};

function promptFilename(prompt: NonNullable<Proposal['prompt']>): string {
  return prompt.promptType === 'stage'
    ? `stage-${prompt.stageId}.md`
    : `${prompt.promptType}.md`;
}

function statusLabel(t: T, proposal: Proposal): string {
  return proposal.kind === 'merge' && proposal.status === 'applied'
    ? t('proposal.status.approved')
    : t(`proposal.status.${proposal.status}`);
}

/** Rule, file and reason of each finding that held a merge. */
export function MergeFindingsList({
  findings,
  omitted = 0,
}: {
  findings: MergeApproval['findings'];
  omitted?: number;
}) {
  const { t } = useTranslation('objectives');
  return (
    <ul data-ui="merge-approval-findings" className="mt-1.5 space-y-1">
      {findings.map((finding, index) => (
        <li
          key={index}
          data-ui="merge-approval-finding"
          className="text-xs text-muted-foreground"
        >
          <code>{finding.ruleId}</code> · <code>{finding.file}</code>
          <span className="block">{finding.reason}</span>
        </li>
      ))}
      {omitted > 0 && (
        <li className="text-xs text-muted-foreground">
          {t('proposal.more', { count: omitted })}
        </li>
      )}
    </ul>
  );
}

/** Task, exact commit and the rules that held the merge; no file diff. */
function MergeSummary({
  projectId,
  merge,
}: {
  projectId: string;
  merge: MergeApproval;
}) {
  const { t } = useTranslation('objectives');
  return (
    <section data-ui="merge-approval" data-task-id={merge.taskId}>
      <p className="text-sm">
        {t('proposal.task')}{' '}
        <a
          data-ui="merge-approval-task"
          className="underline underline-offset-2"
          href={`/board/${encodeURIComponent(projectId)}?taskId=${encodeURIComponent(merge.taskId)}`}
        >
          {merge.taskTitle ?? merge.taskId}
        </a>
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {t('proposal.commit')}{' '}
        <code data-ui="merge-approval-head" title={merge.headSha}>
          {merge.headSha.slice(0, 12)}
        </code>
      </p>
      <MergeFindingsList findings={merge.findings} omitted={merge.omitted} />
    </section>
  );
}

function DiffLines({ diff }: { diff: string }) {
  return (
    <pre
      data-ui="proposal-diff"
      className="max-h-96 overflow-auto rounded border border-border/60 bg-background/60 p-2 text-[11px] leading-snug"
    >
      {diff.split('\n').map((line, index) => (
        <div
          key={index}
          className={cn(
            'whitespace-pre-wrap break-all',
            line.startsWith('+') &&
              'bg-green-500/10 text-green-700 dark:text-green-400',
            line.startsWith('-') &&
              'bg-red-500/10 text-red-700 dark:text-red-400',
            line.startsWith('…') && 'text-muted-foreground',
          )}
        >
          {line || ' '}
        </div>
      ))}
    </pre>
  );
}

/**
 * One changed file. Its diff lines are in the DOM only while the section is
 * open, so a card with many long, collapsed diffs stays cheap to scroll.
 */
function FileSection({
  file,
  defaultOpen,
}: {
  file: ProposalActionPreview['files'][number];
  defaultOpen: boolean;
}) {
  const { t } = useTranslation('objectives');
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      className="mt-1.5"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-xs text-muted-foreground">
        {file.path} · {t(`proposal.change.${file.change}`)}
      </summary>
      {open && file.diff && <DiffLines diff={file.diff} />}
    </details>
  );
}

function ActionSummary({
  heading,
  kind,
  preview,
  prompt,
}: {
  heading: string;
  kind: Proposal['kind'];
  preview: ProposalActionPreview;
  prompt?: Proposal['prompt'];
}) {
  const { t } = useTranslation('objectives');
  const changed = preview.files.filter((file) => file.change !== 'unchanged');
  return (
    <section data-ui="proposal-action" data-action-type={preview.actionType}>
      <h4 className="text-xs font-medium text-muted-foreground">{heading}</h4>
      <p className="mt-0.5 text-sm">
        {ACTION_LABELS[preview.actionType](t, kind, preview, prompt)}
      </p>
      {preview.targetPath && (
        <code className="mt-0.5 block break-all text-[11px] text-muted-foreground">
          {preview.targetPath}
        </code>
      )}
      {preview.promotion && (
        <div
          data-ui="proposal-promotion"
          className="mt-1 text-xs text-muted-foreground"
        >
          <p>
            <Trans
              t={t}
              i18nKey="proposal.commits"
              values={{
                repository: preview.promotion.repository,
                branch: preview.promotion.branch,
              }}
              components={{ code: <code /> }}
            />
          </p>
          <ul className="mt-0.5 space-y-0.5">
            {preview.promotion.paths.map((target) => (
              <li key={target}>
                <code className="break-all">{target}</code>
              </li>
            ))}
          </ul>
          {!preview.promotion.previousContentAvailable && (
            <p className="mt-1">{t('proposal.previousUnavailable')}</p>
          )}
        </div>
      )}
      {preview.replacesSymlink && (
        <p className="mt-1 text-xs text-muted-foreground">
          {preview.symlinkTarget
            ? t('proposal.symlinkTo', { target: preview.symlinkTarget })
            : t('proposal.symlink')}
        </p>
      )}
      {preview.problem && (
        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
          {preview.problem}
        </p>
      )}
      {changed.map((file) => (
        <FileSection
          key={file.path}
          file={file}
          defaultOpen={changed.length === 1}
        />
      ))}
    </section>
  );
}

type FenceState =
  | { phase: 'loading' }
  | { phase: 'missing' }
  | { phase: 'ready'; proposal: Proposal };

/**
 * Card for a ```carapaproposal {"id": "..."}``` fence. The fence only names a
 * proposal; everything shown and every action comes from the server's record,
 * so an unknown or foreign id renders `fallback` (the plain code block).
 */
export function ProposalFence({
  projectId,
  proposalId,
  fallback,
}: {
  projectId: string;
  proposalId: string;
  fallback: ReactNode;
}) {
  const { t } = useTranslation('objectives');
  const [state, setState] = useState<FenceState>({ phase: 'loading' });
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setState({ phase: 'loading' });
    getProposal(projectId, proposalId)
      .then((proposal) => {
        if (!cancelled) setState({ phase: 'ready', proposal });
      })
      .catch(() => {
        if (!cancelled) setState({ phase: 'missing' });
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, proposalId]);

  // Another request (a second click, another viewer, or the page opened
  // mid-apply) may be applying this proposal: keep reading it until it
  // reaches a terminal status so the final result is shown without a reload.
  const status = state.phase === 'ready' ? state.proposal.status : null;
  const [pollRound, setPollRound] = useState(0);
  useEffect(() => {
    if (status !== 'applying') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      getProposal(projectId, proposalId)
        .then((proposal) => {
          if (!cancelled) setState({ phase: 'ready', proposal });
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setPollRound((round) => round + 1);
        });
    }, APPLYING_POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [status, pollRound, projectId, proposalId]);

  // A pending card may have been decided in another tab or by another user.
  // Re-read it when the page regains focus. The effect is torn down while a
  // decision is in flight (busy), which also drops any re-read started before
  // the decision response, so the decision result always wins.
  useEffect(() => {
    if (status !== 'pending' || busy !== null) return;
    let cancelled = false;
    let inFlight = false;
    const reread = () => {
      if (inFlight) return;
      inFlight = true;
      getProposal(projectId, proposalId)
        .then((proposal) => {
          if (!cancelled) setState({ phase: 'ready', proposal });
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') reread();
    };
    window.addEventListener('focus', reread);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', reread);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [status, busy, projectId, proposalId]);

  if (state.phase === 'missing') return <>{fallback}</>;
  if (state.phase === 'loading') {
    return (
      <div
        data-ui="proposal-card-loading"
        className="my-3 flex items-center gap-2 rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground"
      >
        <Loader2 className="size-3.5 animate-spin" />
        {t('proposal.loading')}
      </div>
    );
  }
  const { proposal } = state;
  const pending = proposal.status === 'pending';
  const canApprove =
    pending &&
    proposal.supported &&
    !proposal.targetChanged &&
    !proposal.approve.problem;

  const decide = async (decision: 'approve' | 'deny') => {
    setBusy(decision);
    setError(null);
    try {
      const next = await decideProposal(projectId, proposalId, decision);
      setState({ phase: 'ready', proposal: next });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t('proposal.requestFailed'),
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      data-ui="proposal-card"
      data-proposal-id={proposal.id}
      data-status={proposal.status}
      className="my-3 space-y-3 rounded-lg border border-border bg-muted/30 p-3"
    >
      <header>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h3 className="min-w-0 break-words text-sm font-medium">
            {proposal.title}
          </h3>
          <code
            data-ui="proposal-id"
            className="select-text break-all text-xs text-muted-foreground"
          >
            {proposal.id}
          </code>
        </div>
        {proposal.merge ? (
          <p className="text-xs text-muted-foreground">
            {t('proposal.mergeApproval')}
          </p>
        ) : proposal.prompt ? (
          <p
            data-ui="proposal-prompt-target"
            className="text-xs text-muted-foreground"
          >
            <Trans
              t={t}
              i18nKey="proposal.promptLine"
              values={{
                file: promptFilename(proposal.prompt),
                project: proposal.prompt.targetProject,
              }}
              components={{ code: <code /> }}
            />
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            <Trans
              t={t}
              i18nKey="proposal.layerLine"
              values={{
                kind: t(`proposal.kind.${proposal.kind}`),
                name: proposal.name,
                layer: t(`proposal.layer.${proposal.targetLayer}`, {
                  defaultValue: proposal.targetLayer.replace(/_/g, ' '),
                }),
              }}
              components={{ code: <code /> }}
            />
          </p>
        )}
        {!proposal.merge && (
          <p className="mt-1 text-sm text-muted-foreground">
            {proposal.rationale}
          </p>
        )}
      </header>

      {proposal.merge ? (
        <MergeSummary projectId={projectId} merge={proposal.merge} />
      ) : (
        <>
          <ActionSummary
            heading={t('proposal.ifApprove')}
            kind={proposal.kind}
            preview={proposal.approve}
            prompt={proposal.prompt}
          />
          {proposal.deny ? (
            <ActionSummary
              heading={t('proposal.ifDeny')}
              kind={proposal.kind}
              preview={proposal.deny}
            />
          ) : (
            <section data-ui="proposal-action" data-action-type="dismiss">
              <h4 className="text-xs font-medium text-muted-foreground">
                {t('proposal.ifDeny')}
              </h4>
              <p className="mt-0.5 text-sm">{t('proposal.dismissText')}</p>
            </section>
          )}
        </>
      )}

      {pending && proposal.targetChanged && (
        <p className="text-xs text-red-600 dark:text-red-400">
          {t('proposal.targetChanged')}
        </p>
      )}
      {pending && !proposal.supported && (
        <p className="text-xs text-muted-foreground">
          {t('proposal.unsupported')}
        </p>
      )}

      {pending ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            data-ui="proposal-approve"
            disabled={!canApprove || busy !== null}
            onClick={() => void decide('approve')}
          >
            {busy === 'approve' ? (
              <Loader2 className="animate-spin" />
            ) : (
              <Check />
            )}
            {t('proposal.approve')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-ui="proposal-deny"
            disabled={busy !== null}
            onClick={() => void decide('deny')}
          >
            {busy === 'deny' ? <Loader2 className="animate-spin" /> : <X />}
            {proposal.deny || proposal.merge
              ? t('proposal.deny')
              : t('proposal.dismiss')}
          </Button>
        </div>
      ) : (
        <p
          data-ui="proposal-decision"
          className="text-xs text-muted-foreground"
        >
          <span className="font-medium text-foreground">
            {statusLabel(t, proposal)}
          </span>
          {proposal.decidedBy &&
            ` ${t('proposal.decidedBy', { name: proposal.decidedBy })}`}
          {proposal.decidedAt &&
            ` · ${new Date(proposal.decidedAt).toLocaleString(uiLocale())}`}
          {proposal.result && <span className="block">{proposal.result}</span>}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
