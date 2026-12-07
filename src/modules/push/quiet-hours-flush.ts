import {
  claimDueDeferredPushes,
  createNotificationPayload,
  redeferNotificationPayloadPushes,
  type ClaimedDeferredPush,
} from '../../db.js';
import { logger } from '../../logger.js';
import {
  defaultPushDispatchDependencies,
  pushToUsersIfAllowed,
  type PushDispatchDependencies,
} from '../tools/push-tools.js';
import { quietWindowEnd } from './quiet-hours.js';

const DIGEST_SUMMARY_LINES = 20;

/** The digest body: up to 20 summaries, then how many more were left out. */
function digestContent(payloads: readonly ClaimedDeferredPush[]): string {
  const lines = payloads
    .slice(0, DIGEST_SUMMARY_LINES)
    .map((payload) => payload.summary);
  const more = payloads.length - lines.length;
  if (more > 0) lines.push(`and ${more} more`);
  return lines.join('\n');
}

/**
 * Send the pushes that quiet hours held back and whose time has come: one push
 * for the user, either the single payload's own or a digest of several. Runs
 * in the periodic sweep; a payload is claimed before anything is sent, so a
 * second sweep never repeats it.
 */
export async function flushDeferredPushes(
  dependencies: Partial<PushDispatchDependencies> = {},
): Promise<void> {
  const deps = { ...defaultPushDispatchDependencies, ...dependencies };
  const now = deps.now();
  const claims = await claimDueDeferredPushes(now.toISOString());
  for (const claim of claims) {
    try {
      await flushUser(claim, now, deps);
    } catch (err) {
      logger.warn(
        { user_id: claim.user_id, err: String(err) },
        '[push] quiet-hours flush failed',
      );
    }
  }
}

async function flushUser(
  claim: Awaited<ReturnType<typeof claimDueDeferredPushes>>[number],
  now: Date,
  deps: PushDispatchDependencies,
): Promise<void> {
  const { user_id, window_end } = claim;
  const nowIso = now.toISOString();
  const eligible = new Map<string, boolean>();
  const remaining: (ClaimedDeferredPush & { push_group_folder: string })[] = [];
  for (const payload of claim.payloads) {
    const folder = payload.push_group_folder;
    if (payload.acked_at || payload.expires_at <= nowIso || !folder) continue;
    if (!eligible.has(folder))
      eligible.set(
        folder,
        (await deps.resolveEligibility(folder, user_id)).allowed,
      );
    if (eligible.get(folder))
      remaining.push({ ...payload, push_group_folder: folder });
  }

  const base = { user_id, deferred_count: remaining.length };
  if (remaining.length === 0) {
    logger.info(
      {
        ...base,
        outcome: 'deferred_dropped',
        claimed_count: claim.payloads.length,
      },
      '[push] dispatch',
    );
    return;
  }

  // The user may have moved their window since the push was deferred.
  const quietHours = await deps.loadQuietHours(user_id);
  const windowEnd = quietHours ? quietWindowEnd(quietHours, now) : null;
  if (windowEnd) {
    const until = windowEnd.toISOString();
    await redeferNotificationPayloadPushes(
      remaining.map((payload) => payload.id),
      until,
    );
    logger.info(
      { ...base, outcome: 'deferred', deferred_until: until },
      '[push] dispatch',
    );
    return;
  }

  const options = { skipQuietHours: true, deferredCount: remaining.length };
  const noExclusions = new Set<string>();
  if (remaining.length === 1) {
    const [only] = remaining;
    await pushToUsersIfAllowed(
      only.push_group_folder,
      user_id,
      only.id,
      deps,
      noExclusions,
      options,
    );
    return;
  }

  // Born acknowledged so the bell keeps only the originals; the push ref still
  // opens it. The episode id makes a repeated flush of the same window a no-op.
  const digest = await createNotificationPayload({
    user_id,
    kind: 'text',
    summary: `${remaining.length} notifications`,
    content: digestContent(remaining),
    source_tool_use_id: `quiet-digest:${user_id}:${window_end}`,
    acked: true,
  });
  if (!digest.created) {
    logger.info(
      { ...base, outcome: 'deferred_dropped', reason: 'digest_exists' },
      '[push] dispatch',
    );
    return;
  }
  await pushToUsersIfAllowed(
    remaining[0].push_group_folder,
    user_id,
    digest.id,
    deps,
    noExclusions,
    options,
  );
}
