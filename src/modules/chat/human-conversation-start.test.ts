import { beforeAll, beforeEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';

import { DATA_DIR } from '../../config.js';
import { drizzleDbRef } from '../../db/drizzle-client.js';
import { createUser, initDatabase } from '../../db.js';
import {
  conversations as conversationRows,
  projects,
} from '../../db/schema.js';
import { effectiveProjectUploadDir } from '../../sandbox/effective-settings.js';
import { truncateTestDb } from '../../test-helpers.js';
import type { RegisteredGroup } from '../../types.js';
import {
  createHumanConversation,
  deleteHumanConversation,
} from './human-conversation-start.js';

let groupCounter = 0;

beforeAll(() => initDatabase(':memory:'));
beforeEach(truncateTestDb);

async function setup() {
  // One group per test: the tests touch the group's upload dir on disk, which
  // truncateTestDb does not reset.
  const group = `human-conv-start-${groupCounter++}`;
  await drizzleDbRef.current.insert(projects).values({
    id: group,
    jid: `${group}@web`,
    name: group,
    folder: group,
    trigger: '!',
    added_at: new Date().toISOString(),
    is_main: 0,
  });
  const user = await createUser(
    `human-conv-owner-${groupCounter}`,
    'pw',
    'user',
  );
  const registered = {
    name: group,
    folder: group,
    trigger: '!',
    added_at: new Date().toISOString(),
    settings: { defaultSandboxInstance: `instance-${group}` },
  } as RegisteredGroup;
  return { user, group: registered };
}

function conversationRowsForGroup(folder: string) {
  return drizzleDbRef.current
    .select()
    .from(conversationRows)
    .where(eq(conversationRows.group_folder, folder));
}

test('a storage failure while preparing the conversation removes the conversation again', async () => {
  const { user, group } = await setup();
  // Make the project upload directory unusable — a regular file where the
  // upload dir should be, so the pinned directory open refuses it.
  const uploadDir = effectiveProjectUploadDir(group, DATA_DIR);
  fs.mkdirSync(path.dirname(uploadDir), { recursive: true });
  fs.writeFileSync(uploadDir, 'not a directory');

  await expect(
    createHumanConversation({
      target: group,
      userId: user.id,
      userName: 'Owner',
      title: 'Mail: repro',
      files: [
        { name: 'a.txt', buffer: Buffer.from('x'), mimetype: 'text/plain' },
      ],
    }),
  ).rejects.toThrow();

  // The failed call must not leave the new conversation behind.
  expect(await conversationRowsForGroup(group.folder)).toHaveLength(0);
});

test('deleteHumanConversation removes the conversation again', async () => {
  const { user, group } = await setup();
  const prepared = await createHumanConversation({
    target: group,
    userId: user.id,
    userName: 'Owner',
    title: 'Mail: hello',
    files: [
      { name: 'a.txt', buffer: Buffer.from('x'), mimetype: 'text/plain' },
    ],
  });
  expect(await conversationRowsForGroup(group.folder)).toHaveLength(1);

  await deleteHumanConversation(group, prepared.conversation.id);
  expect(await conversationRowsForGroup(group.folder)).toHaveLength(0);
});
