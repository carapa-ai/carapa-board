import { getUserMainFolder, listActiveAdminIds } from '../../db.js';
import { logger } from '../../logger.js';
import { notifyUserSystem } from '../tools/push-tools.js';

/** Where an admin handles the request: Users & Roles. */
const USERS_ACTION_URL = '/users';

/** Delivers one system notification; the user's personal main carries the push. */
async function notifyUser(
  userId: string,
  input: {
    summary: string;
    content: string;
    source_id: string;
    action_url?: string;
  },
): Promise<void> {
  const mainFolder = await getUserMainFolder(userId);
  await notifyUserSystem(userId, mainFolder ?? '', {
    ...input,
    suppress_push: !mainFolder,
  });
}

/** Tells every active admin, the requester included when they are one, that an account asked to be deleted. Never throws. */
export async function notifyAdminsOfDeletionRequest(
  user: { id: string; username: string },
  requestedAt: string,
): Promise<void> {
  try {
    const adminIds = await listActiveAdminIds();
    await Promise.all(
      adminIds.map((adminId) =>
        notifyUser(adminId, {
          summary: `${user.username} asked to delete their account`,
          content: `${user.username} asked to delete their account. Open Users & Roles to approve or reject the request.`,
          source_id: `account-deletion-request:${user.id}:${requestedAt}`,
          action_url: USERS_ACTION_URL,
        }),
      ),
    );
  } catch (err) {
    logger.warn(
      { userId: user.id, err: String(err) },
      'Failed to notify admins about an account deletion request',
    );
  }
}

/** Tells the user that an admin rejected their deletion request. Never throws. */
export async function notifyUserOfRejectedDeletion(
  userId: string,
  requestedAt: string,
  reason: string | undefined,
): Promise<void> {
  try {
    const head = 'Your request to delete your account was rejected';
    await notifyUser(userId, {
      summary: reason ? `${head}: ${reason}` : head,
      content: reason ? `${head}.\n\nReason: ${reason}` : `${head}.`,
      source_id: `account-deletion-rejected:${userId}:${requestedAt}`,
    });
  } catch (err) {
    logger.warn(
      { userId, err: String(err) },
      'Failed to notify user about a rejected account deletion request',
    );
  }
}
