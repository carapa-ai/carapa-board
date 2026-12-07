/**
 * Module registry.
 *
 * Core calls registerModule() for each built-in module at boot, and
 * loadPlugins() registers the plugins found in PLUGINS_DIR. Then it uses
 * the aggregate helpers to init/shutdown/register tools/mount routes.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Router } from 'express';
import type { McpServerDeps } from '../mcp/auth.js';
import type {
  CarapaModule,
  ModuleDeviceRoute,
  ModuleRelayToken,
  ModuleToolScope,
  ModuleToolset,
} from './types.js';
import type { ToolDefinition } from './tools/types.js';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DISABLED_PLUGINS, PLUGINS_DIR } from '../config.js';
import { logger } from '../logger.js';

const modules: CarapaModule[] = [];
const toolsetListeners: Array<(name: string) => void> = [];
// Names of the plugins loadPlugins() registered, in directory-name order.
const loadedPluginNames: string[] = [];

export function registerModule(mod: CarapaModule): void {
  modules.push(mod);
  for (const toolset of mod.toolsets ?? []) {
    for (const listener of toolsetListeners) listener(toolset.name);
  }
}

/**
 * Calls `listener` with the name of every toolset declared by a registered
 * module, now and for each module registered later (enabled or not).
 */
export function onModuleToolsetDeclared(
  listener: (name: string) => void,
): void {
  toolsetListeners.push(listener);
  for (const mod of modules) {
    for (const toolset of mod.toolsets ?? []) listener(toolset.name);
  }
}

/** Toolsets that are active for every group: declared `defaultActive` by an enabled module. */
export function getModuleDefaultToolsets(): string[] {
  return getEnabledModules().flatMap((mod) =>
    (mod.toolsets ?? [])
      .filter((t) => t.defaultActive && !t.activeFor)
      .map((t) => t.name),
  );
}

/** Gated toolsets (declaring `activeFor`) of registered modules, enabled or not. */
export function getModuleGatedToolsets(): Array<{
  name: string;
  activeFor: NonNullable<ModuleToolset['activeFor']>;
  enabled: boolean;
}> {
  return modules.flatMap((mod) =>
    (mod.toolsets ?? []).flatMap((t) =>
      t.activeFor
        ? [{ name: t.name, activeFor: t.activeFor, enabled: mod.isEnabled() }]
        : [],
    ),
  );
}

/** Agent permissions declared by registered modules, enabled or not. */
export function getModuleAgentPermissions(): string[] {
  return modules.flatMap((mod) => mod.agentPermissions ?? []);
}

/** Project settings keys declared by registered modules, enabled or not. */
export function getModuleProjectSettingKeys(): string[] {
  return modules.flatMap((mod) => mod.projectSettings ?? []);
}

/**
 * Settings keys holding secrets: core's `brainAuthToken` plus the
 * `secretProjectSettings` of every registered module, enabled or not.
 */
export function getSecretProjectSettingKeys(): string[] {
  return [
    'brainAuthToken',
    ...modules.flatMap((mod) => mod.secretProjectSettings ?? []),
  ];
}

/** Device-token routes declared by enabled modules, in registration order. */
export function getModuleDeviceRoutes(): Array<{
  module: string;
  rule: ModuleDeviceRoute;
}> {
  return getEnabledModules().flatMap((mod) =>
    (mod.deviceRoutes ?? []).map((rule) => ({ module: mod.name, rule })),
  );
}

/** Relay tokens declared by enabled modules, in registration order. */
export function getModuleRelayTokens(): Array<{
  module: string;
  relayToken: ModuleRelayToken;
}> {
  return getEnabledModules().flatMap((mod) =>
    (mod.relayTokens ?? []).map((relayToken) => ({
      module: mod.name,
      relayToken,
    })),
  );
}

const PLUGIN_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

function isModuleShape(value: unknown): value is CarapaModule {
  if (typeof value !== 'object' || value === null) return false;
  const mod = value as Partial<CarapaModule>;
  return typeof mod.name === 'string' && typeof mod.isEnabled === 'function';
}

/** A registered module that always reports itself as not enabled. */
function asDisabled(mod: CarapaModule): CarapaModule {
  return new Proxy(mod, {
    get: (target, prop) =>
      prop === 'isEnabled' ? () => false : Reflect.get(target, prop, target),
  });
}

/**
 * Registers every plugin in PLUGINS_DIR: `<name>/server/index.ts` must default-
 * export a CarapaModule named like its directory. A broken plugin is logged and
 * skipped. Plugins named in DISABLED_PLUGINS are registered but never enabled.
 * Returns the registered plugin names in directory-name order.
 */
export async function loadPlugins(): Promise<string[]> {
  let dirs: string[] = [];
  try {
    dirs = fs
      .readdirSync(PLUGINS_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory() && PLUGIN_NAME_PATTERN.test(e.name))
      .map((e) => e.name)
      .sort();
  } catch (err) {
    logger.debug({ err, dir: PLUGINS_DIR }, 'No plugins directory');
  }

  const loaded: string[] = [];
  for (const dir of dirs) {
    if (dir === 'app') {
      logger.warn({ plugin: dir }, 'Plugin name is reserved — skipping');
      continue;
    }
    const entry = path.join(PLUGINS_DIR, dir, 'server', 'index.ts');
    if (!fs.existsSync(entry)) continue;
    let mod: unknown;
    try {
      mod = (await import(pathToFileURL(entry).href)).default;
    } catch (err) {
      logger.error({ plugin: dir, err }, 'Plugin import failed — skipping');
      continue;
    }
    if (!isModuleShape(mod) || mod.name !== dir) {
      logger.error(
        { plugin: dir },
        'Plugin default export is not a module named like its directory — skipping',
      );
      continue;
    }
    if (modules.some((m) => m.name === mod.name)) {
      logger.warn(
        { plugin: dir },
        'Plugin name is already a registered module — skipping',
      );
      continue;
    }
    const takenKeys = getModuleProjectSettingKeys();
    const duplicateKey = (mod.projectSettings ?? []).find((key) =>
      takenKeys.includes(key),
    );
    if (duplicateKey !== undefined) {
      logger.warn(
        { plugin: dir, key: duplicateKey },
        'Plugin declares a project setting another module already declares — skipping',
      );
      continue;
    }
    const undeclaredSecret = (mod.secretProjectSettings ?? []).find(
      (key) => !(mod.projectSettings ?? []).includes(key),
    );
    if (undeclaredSecret !== undefined) {
      logger.warn(
        { plugin: dir, key: undeclaredSecret },
        'Plugin secret project setting is not in its project settings — skipping',
      );
      continue;
    }
    registerModule(DISABLED_PLUGINS.includes(dir) ? asDisabled(mod) : mod);
    loaded.push(dir);
  }

  for (const name of DISABLED_PLUGINS) {
    if (!loaded.includes(name)) {
      logger.warn({ plugin: name }, 'DISABLED_PLUGINS names no loaded plugin');
    }
  }
  loadedPluginNames.length = 0;
  loadedPluginNames.push(...loaded);
  return loaded;
}

/** Names of the plugins loadPlugins() registered, in directory-name order. */
export function getLoadedPluginNames(): string[] {
  return [...loadedPluginNames];
}

function getEnabledModules(): CarapaModule[] {
  return modules.filter((m) => m.isEnabled());
}

export async function initModules(): Promise<void> {
  for (const mod of getEnabledModules()) {
    if (mod.init) {
      try {
        await mod.init();
        logger.info({ module: mod.name }, 'Module initialized');
      } catch (err) {
        logger.warn(
          { module: mod.name, err },
          'Module init failed — continuing without it',
        );
      }
    }
  }
}

export async function shutdownModules(): Promise<void> {
  for (const mod of getEnabledModules()) {
    if (mod.shutdown) {
      try {
        await mod.shutdown();
      } catch (err) {
        logger.warn({ module: mod.name, err }, 'Module shutdown error');
      }
    }
  }
}

export function registerModuleTools(
  server: McpServer,
  deps: McpServerDeps,
  scope?: any,
): void {
  for (const mod of getEnabledModules()) {
    if (mod.registerTools) {
      mod.registerTools(server, deps, scope);
    }
  }
}

export async function prepareModuleTools(
  scope: ModuleToolScope,
  transport: 'mcp' | 'direct-llm',
): Promise<void> {
  for (const mod of getEnabledModules()) {
    if (mod.prepareTools) {
      try {
        await mod.prepareTools(scope, transport);
      } catch (err) {
        logger.warn(
          { module: mod.name, err },
          'Module prepareTools failed — continuing without it',
        );
      }
    }
  }
}

export function getModuleScopedMcpTools(
  scope: ModuleToolScope,
): ToolDefinition[] {
  return getEnabledModules().flatMap((mod) =>
    mod.getScopedMcpTools ? mod.getScopedMcpTools(scope) : [],
  );
}

export function getModuleRouters(): Router[] {
  return getEnabledModules()
    .filter((m) => m.getRouter)
    .map((m) => m.getRouter!());
}

export function getModuleConfigFlags(): Record<string, unknown> {
  const flags: Record<string, unknown> = {};
  for (const mod of getEnabledModules()) {
    if (mod.getConfigFlags) {
      Object.assign(flags, mod.getConfigFlags());
    }
  }
  return flags;
}
