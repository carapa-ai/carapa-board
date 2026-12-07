import { Router } from 'express';
import {
  LOCALE_CODE_PATTERN,
  LOCALE_NAMESPACE_PATTERN,
} from '../lib/locale-pack-rules.js';
import { listLocalePacks, readLocaleFile } from '../lib/locale-packs.js';
import { requireAuth } from './auth-helpers.js';

const router = Router();

// Packs change on disk without a restart: never let a client cache the list.
router.get('/locales', requireAuth, async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ locales: await listLocalePacks() });
});

router.get('/locales/:code/:namespace', requireAuth, async (req, res) => {
  const { code, namespace } = req.params;
  if (
    !LOCALE_CODE_PATTERN.test(code) ||
    !LOCALE_NAMESPACE_PATTERN.test(namespace)
  ) {
    return res.status(400).json({ error: 'Invalid language or namespace' });
  }
  // "manifest" is pack metadata, not a translation namespace.
  const result =
    namespace === 'manifest'
      ? ({ status: 'missing' } as const)
      : await readLocaleFile(code, namespace);
  if (result.status === 'missing') {
    return res.status(404).json({ error: 'Language pack file not found' });
  }
  if (result.status === 'invalid') {
    return res
      .status(422)
      .json({ error: `Invalid language pack file: ${result.reason}` });
  }
  res.set('Cache-Control', 'no-store');
  return res.json(result.value);
});

export default router;
