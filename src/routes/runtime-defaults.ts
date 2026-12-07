import { Router } from 'express';
import { putRuntimeDefaultOverrides } from '../db.js';
import {
  getRuntimeDefaultOverridesState,
  setRuntimeDefaultOverrides,
  validateDefaultOverrides,
} from '../lib/chat-agents.js';
import { runtimeChanges } from '../lib/runtime-changes.js';
import { requireAdmin } from './_helpers.js';

export const runtimeDefaultsRouter = Router();

runtimeDefaultsRouter.get(
  '/admin/runtime-defaults',
  requireAdmin,
  (_req, res) => {
    res.json(getRuntimeDefaultOverridesState());
  },
);

// Serialize replacements so the database and in-memory layer have the same order.
let pending: Promise<void> = Promise.resolve();
runtimeDefaultsRouter.put(
  '/admin/runtime-defaults',
  requireAdmin,
  async (req, res) => {
    const input: unknown = req.body;
    const operation = pending.then(async () => {
      const validation = validateDefaultOverrides(input);
      if (validation) return { validation };
      await putRuntimeDefaultOverrides(input as Record<string, unknown>);
      setRuntimeDefaultOverrides(input as Record<string, unknown>);
      runtimeChanges.emit('catalog');
      return { state: getRuntimeDefaultOverridesState() };
    });
    pending = operation.then(
      () => {},
      () => {},
    );
    try {
      const result = await operation;
      if (result.validation) {
        res.status(400).json(result.validation);
        return;
      }
      res.json(result.state);
    } catch (error) {
      res.status(500).json({ error: 'Could not save runtime defaults' });
    }
  },
);
