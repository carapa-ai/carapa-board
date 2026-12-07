/**
 * Standard contract for optional CarapaBoard modules.
 *
 * Each module implements this interface. Core loads enabled modules at boot
 * and delegates lifecycle, tool registration, and route mounting to them.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Router } from 'express';
import type { McpServerDeps } from '../mcp/auth.js';
import type { ToolDefinition } from './tools/types.js';
import type { RegisteredGroup } from '../types.js';

/** The agent scope a tool list is built for. */
export interface ModuleToolScope {
  group_folder: string;
  kind?: string;
}

/** A toolset a module owns: `name` is its key in `TOOLSET_MODULES`. */
export interface ModuleToolset {
  name: string;
  /** Active for every group while the module's `isEnabled()` is true. */
  defaultActive?: boolean;
  /**
   * Makes this a gated toolset: a group has it exactly when the module is
   * enabled and this returns true. It is never listed as configurable or
   * loadable, ignores `disabledToolsets` and `load_toolset`, and
   * `defaultActive` has no effect on it.
   */
  activeFor?: (group: RegisteredGroup | undefined) => boolean;
}

export interface ModuleDeviceRoute {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  route: string;
  scopes: string[];
}

export interface ModuleRelayToken {
  scope: string;
  envVar: string;
  token(group: RegisteredGroup): string | undefined;
}

export interface CarapaModule {
  /** Unique module identifier (e.g. 'whisper', 'vector-store') */
  name: string;

  /** Whether the module is enabled (checks feature flags, config) */
  isEnabled(): boolean;

  /** Initialize the module (connect to services, etc). Non-blocking. */
  init?(): Promise<void>;

  /** Clean shutdown */
  shutdown?(): Promise<void>;

  /** Register MCP tools on the agent server */
  registerTools?(server: McpServer, deps: McpServerDeps, scope?: any): void;

  /**
   * Awaited before a tool list is built for `scope`, so a module can load its
   * tools lazily. `transport` says which kind of list is about to be built.
   */
  prepareTools?(
    scope: ModuleToolScope,
    transport: 'mcp' | 'direct-llm',
  ): Promise<void>;

  /** Extra tool definitions for the MCP server built for `scope` */
  getScopedMcpTools?(scope: ModuleToolScope): ToolDefinition[];

  /** Return an Express Router with module-specific routes */
  getRouter?(): Router;

  /**
   * HTTP operations a device token may call on this module's routes. `route` is
   * relative to `/api` like the core policy (`:param` matches one segment, `*`
   * the rest). Every scope must exist in `src/lib/device-auth/scopes.ts`;
   * a rule with an unknown scope never matches and is logged once.
   */
  deviceRoutes?: ModuleDeviceRoute[];

  /** Config keys to expose via GET /api/config */
  getConfigFlags?(): Record<string, unknown>;

  /**
   * Toolsets this module owns. Read from every registered module, enabled or
   * not, so a switched-off module's toolset stays a known name; `defaultActive`
   * only counts while `isEnabled()` is true.
   */
  toolsets?: ModuleToolset[];

  /** Permissions added to the standard agent permission set (`getAgentPermissions()`). */
  agentPermissions?: string[];

  /**
   * Top-level project settings keys this module owns. Read from every
   * registered module, enabled or not (like `toolsets`), so a switched-off
   * module's stored values are still accepted on save.
   */
  projectSettings?: string[];

  /**
   * Keys of `projectSettings` that hold secrets. Core encrypts them at rest,
   * never returns them in API responses (it reports `<key>Set` instead), caps
   * them at the token length on save and treats them as known credentials for
   * public content. Must be a subset of `projectSettings`.
   */
  secretProjectSettings?: string[];

  /**
   * Per-project relay tokens injected into sandboxes as env vars and synced
   * to CarapaBox's relay-token store on project settings save. Read from
   * enabled modules only; `undefined` or empty means no token.
   */
  relayTokens?: ModuleRelayToken[];
}
