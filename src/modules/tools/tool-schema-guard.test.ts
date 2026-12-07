import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, spyOn, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { memorizeTool } from '../memory/tools.js';
import { PLUGINS_DIR } from '../../config.js';
import { logger } from '../../logger.js';
import { getOpenAITools, registerToolsToMcp } from './index.js';
import { TOOLSET_MODULES, getAllTools } from './registry.js';
import type { ToolDefinition } from './types.js';

/**
 * The Antigravity (Gemini) harness silently drops MCP tools whose advertised
 * schema is larger than ~4 KB or uses oneOf/allOf or non-null object/array
 * anyOf unions. Keep every advertised tool inside that boundary.
 */
const MAX_TOOL_BYTES = 4096;
const SCALAR_TYPES = new Set(['string', 'number', 'integer', 'boolean']);

function isNullBranch(branch: unknown): boolean {
  return (branch as { type?: unknown })?.type === 'null';
}

function isScalarBranch(branch: unknown): boolean {
  const type = (branch as { type?: unknown })?.type;
  return typeof type === 'string' && SCALAR_TYPES.has(type);
}

/** JSON-pointer-like paths of every construct the harness cannot load. */
function findUnsupportedConstructs(node: unknown, path: string): string[] {
  if (Array.isArray(node)) {
    return node.flatMap((item, i) =>
      findUnsupportedConstructs(item, `${path}/${i}`),
    );
  }
  if (node === null || typeof node !== 'object') return [];
  const found: string[] = [];
  for (const [key, value] of Object.entries(node)) {
    const child = `${path}/${key}`;
    if (key === 'oneOf' || key === 'allOf') found.push(`${child} (${key})`);
    if (key === 'anyOf' && Array.isArray(value)) {
      const nullable = value.length === 2 && value.some(isNullBranch);
      if (!nullable && !value.every(isScalarBranch)) {
        found.push(`${child} (anyOf with non-scalar branches)`);
      }
    }
    found.push(...findUnsupportedConstructs(value, child));
  }
  return found;
}

test('every advertised MCP tool stays inside the Antigravity-loadable schema boundary', async () => {
  const server = new McpServer({ name: 'schema-guard', version: '1' });
  registerToolsToMcp(server, { getRegisteredGroups: () => ({}) } as any);
  const [serverTransport, clientTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'schema-guard-client', version: '1' });
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  try {
    const { tools } = await client.listTools();
    const advertised = new Set(tools.map((tool) => tool.name));
    // Every registered tool that MCP exposes must be covered by this guard.
    for (const tool of getAllTools().filter(
      (t) => !t.mcpExempt && !t.mainOnly,
    )) {
      expect(advertised.has(tool.name)).toBe(true);
    }
    for (const tool of ['memorize', 'notify_user']) {
      expect(advertised.has(tool)).toBe(true);
    }

    const violations: string[] = [];
    for (const tool of tools) {
      const size = Buffer.byteLength(
        JSON.stringify({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        }),
      );
      if (size > MAX_TOOL_BYTES) {
        violations.push(`${tool.name}: ${size} B exceeds ${MAX_TOOL_BYTES} B`);
      }
      for (const path of findUnsupportedConstructs(tool.inputSchema, '')) {
        violations.push(`${tool.name} (${size} B): ${path}`);
      }
    }
    expect(violations).toEqual([]);
  } finally {
    await client.close();
    await server.close();
  }
});

test('memorize still accepts string tags although only an array is advertised', () => {
  const schema = memorizeTool.inputSchema.tags!;
  expect(schema.parse(['a', 'b'])).toEqual(['a', 'b']);
  expect(schema.parse('["a","b"]')).toEqual(['a', 'b']);
  expect(schema.parse('a, b')).toEqual(['a', 'b']);
  expect(schema.parse('')).toBeUndefined();
  expect(schema.safeParse(5).success).toBe(false);
  expect(
    z.object(memorizeTool.inputSchema).parse({ tags: '' }).tags,
  ).toBeUndefined();
});

test('every registered tool, plugin tools included, converts for Direct-LLM', async () => {
  // Plugin tool files register their toolset on import; the registry is
  // restored afterwards because test files share one process.
  const registryBefore = { ...TOOLSET_MODULES };
  const warn = spyOn(logger, 'warn');
  try {
    // The backend test image does not ship plugins/ at all.
    const pluginDirs = existsSync(PLUGINS_DIR) ? readdirSync(PLUGINS_DIR) : [];
    for (const dir of pluginDirs) {
      const file = path.join(PLUGINS_DIR, dir, 'server', 'tools.ts');
      if (existsSync(file)) await import(pathToFileURL(file).href);
    }
    const advertised = getOpenAITools();
    const expected = getAllTools().filter((tool) => !tool.mainOnly);
    expect(advertised.map((tool) => tool.function.name).sort()).toEqual(
      expected.map((tool) => tool.name).sort(),
    );
    expect(warn).not.toHaveBeenCalled();
    // The whiteboard plugin is a gitignored clone; absent in some checkouts.
    const draw = advertised.find(
      (tool) => tool.function.name === 'whiteboard_draw',
    );
    if (draw) {
      const shape = (draw.function.parameters as any).properties.add.items;
      expect(JSON.stringify(shape)).toContain('"color":{"type":"string"');
    }
  } finally {
    warn.mockRestore();
    for (const name of Object.keys(TOOLSET_MODULES)) {
      if (!(name in registryBefore)) delete TOOLSET_MODULES[name];
    }
    Object.assign(TOOLSET_MODULES, registryBefore);
  }
});

test('a tool whose schema cannot become JSON Schema is skipped with a warning', () => {
  const broken: ToolDefinition = {
    name: 'schema_guard_broken',
    description: 'Fixture with a transform in its input schema',
    inputSchema: {
      color: z.string().transform((value) => value.toLowerCase()),
    },
    handler: async () => 'ok',
  };
  const previous = TOOLSET_MODULES.schema_guard_fixture;
  TOOLSET_MODULES.schema_guard_fixture = [broken];
  const warn = spyOn(logger, 'warn').mockImplementation(() => {});
  try {
    const names = getOpenAITools().map((tool) => tool.function.name);
    expect(names).not.toContain('schema_guard_broken');
    expect(names).toContain('memorize');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls[0])).toContain('schema_guard_broken');
    const memorize = getOpenAITools(undefined, ['memorize'])[0]!.function
      .parameters as any;
    expect(memorize.properties.tags.type).toBe('array');
    expect(memorize.properties.tags.items.type).toBe('string');
    expect(memorize.required ?? []).not.toContain('tags');
  } finally {
    warn.mockRestore();
    if (previous) TOOLSET_MODULES.schema_guard_fixture = previous;
    else delete TOOLSET_MODULES.schema_guard_fixture;
  }
});
