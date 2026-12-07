/* eslint-disable no-console */
/**
 * Module boundary guard: fails when a bounded module (a directory under
 * `src/modules/` listed in scripts/module-boundary-allowlist.json) imports core
 * code, or when core code imports the module's internals.
 *
 * Run from the repo root:  bun scripts/check-module-boundary.ts
 *
 * Pure static text scan: no imports of app code. Scan set is `src/**\/*.ts`
 * minus `*.test.ts`, `*.integration.ts` and `*.d.ts` (plus plugins, below). Comments, string
 * contents and regex literals are blanked before matching.
 *
 * Rules, for each bounded module `<m>`:
 *   1. Outbound: a file under `src/modules/<m>/` may import, by relative
 *      specifier, only files under `src/modules/<m>/`, `src/modules/types.ts`
 *      and files under `src/modules/host/`.
 *   2. Inbound: a file outside `src/modules/<m>/` may not import a file under
 *      it, except `src/index.ts` importing `src/modules/<m>/index.ts`.
 *
 * Plugins (`plugins/<name>/`, found by listing the directory, never named in
 * the allowlist) are bounded modules too. Their scan set is
 * `plugins/<name>/**\/*.ts` with the same exclusions, plus the UI part
 * `plugins/<name>/ui/**\/*.ts` and `*.tsx` (without `*.test.ts(x)`,
 * `*.vitest.ts(x)`, `*.d.ts` and `node_modules`). For each plugin `<p>`:
 *   1. Outbound: a file under `plugins/<p>/` outside `ui/` may import, by
 *      relative specifier, only files under `plugins/<p>/` (but not
 *      `plugins/<p>/ui/`), `src/modules/types.ts` and files under
 *      `src/modules/host/`.
 *   2. UI outbound: a file under `plugins/<p>/ui/` may import, by relative
 *      specifier, only files under `plugins/<p>/ui/` and files under
 *      `ui/src/plugin-host/`.
 *   3. Inbound: no file outside `plugins/<p>/` (core or another plugin) may
 *      import a file under it.
 *   4. No allowlist: every plugin crossing fails.
 *
 * Counted imports: `import ... from`, `import type ... from`, side-effect
 * `import '...'`, `export ... from` and `import('...')` with a string literal.
 * Bare specifiers (npm packages, `node:` builtins) are ignored; a `.js`
 * specifier resolves to its `.ts` source; a specifier without extension
 * resolves as the UI build does (`.ts`, `.tsx`, `/index.ts`, `/index.tsx`). One edge = one importing file plus
 * one imported file.
 *
 * The allowlist records the crossings that existed when the guard was added,
 * one `"<importer> -> <imported>"` entry per edge. It can only shrink:
 *   - a crossing that is not listed fails;
 *   - a listed edge that no longer exists fails ("remove the stale entry").
 *
 * Limits: non-literal dynamic imports, `require()` and path aliases are not
 * seen; couplings that are not imports (toolset names, permission strings,
 * setting keys) are out of scope.
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripSource } from './check-group-fs';

export interface BoundaryAllowlist {
  modules: string[];
  edges: string[];
}

export interface ImportEdge {
  from: string;
  to: string;
}

const ALLOWLIST_PATH = 'scripts/module-boundary-allowlist.json';
const MODULES_DIR = 'src/modules';
const PLUGINS_DIR = 'plugins';
const ENTRY_FILE = 'src/index.ts';
const CONTRACT_FILE = 'src/modules/types.ts';
const HOST_DIR = 'src/modules/host/';
const UI_HOST_DIR = 'ui/src/plugin-host/';

// `from '...'` of an import / export clause. The clause prefix holds no
// semicolon, so it cannot run into a previous statement; quoted binding names
// (`export { a as "b" } from`) are blanked literals inside it.
const FROM_RE =
  /\b(?:import|export)\b(?:[^'"`;]|' *'|" *")*?\bfrom\s*(?<q>['"])(?<body> *)\k<q>/g;
const SIDE_EFFECT_RE = /\bimport\s*(?<q>['"])(?<body> *)\k<q>/g;
// Import options (`import('x', { with: ... })`) may follow the specifier.
const DYNAMIC_RE = /\bimport\s*\(\s*(?<q>['"])(?<body> *)\k<q>(?=\s*[,)])/g;

const edgeKey = (edge: ImportEdge): string => `${edge.from} -> ${edge.to}`;

/** Relative import specifiers of one source file (comments and strings blanked for matching). */
export function importSpecifiers(rawSource: string): string[] {
  const source = rawSource.replace(/\r\n?/g, '\n');
  const code = stripSource(source);
  const withStrings = stripSource(source, true);
  const specifiers: string[] = [];
  for (const pattern of [FROM_RE, SIDE_EFFECT_RE, DYNAMIC_RE]) {
    for (const match of code.matchAll(pattern)) {
      // Every pattern ends on the closing quote of a blanked literal (spaces
      // only); read the literal's text from the copy that keeps strings.
      const length = match.groups?.body.length ?? 0;
      const start = match.index + match[0].length - 1 - length;
      specifiers.push(withStrings.slice(start, start + length));
    }
  }
  return specifiers.filter((specifier) => specifier.startsWith('.'));
}

/** Repo-relative path of the source file a relative specifier points at. */
function resolveSpecifier(root: string, file: string, specifier: string) {
  const target = path.posix.join(path.posix.dirname(file), specifier);
  if (target.endsWith('.js')) return `${target.slice(0, -3)}.ts`;
  if (/\.\w+$/.test(target)) return target;
  for (const candidate of [
    `${target}.ts`,
    `${target}.tsx`,
    `${target}/index.ts`,
    `${target}/index.tsx`,
  ]) {
    if (fs.existsSync(path.join(root, candidate))) return candidate;
  }
  return `${target}.ts`;
}

/** Scannable `.ts` files below `base` (repo-relative), without tests, declarations and `node_modules`. */
function listTsFiles(root: string, base: string, skipTopDirs: string[] = []) {
  return (
    fs.readdirSync(path.join(root, base), { recursive: true }) as string[]
  )
    .map((entry) => entry.split(path.sep).join('/'))
    .filter(
      (entry) =>
        entry.endsWith('.ts') &&
        !entry.endsWith('.test.ts') &&
        !entry.endsWith('.integration.ts') &&
        !entry.endsWith('.d.ts') &&
        !entry.split('/').includes('node_modules') &&
        !skipTopDirs.includes(entry.split('/')[0]),
    )
    .map((entry) => `${base}/${entry}`);
}

const UI_EXCLUDED_RE = /\.(?:test|vitest|d)\.tsx?$/;

/** Scannable `.ts` and `.tsx` files below a plugin's `ui/` directory (none when it has no `ui/`). */
function listPluginUiFiles(root: string, uiDir: string) {
  if (!fs.existsSync(path.join(root, uiDir))) return [];
  return (
    fs.readdirSync(path.join(root, uiDir), { recursive: true }) as string[]
  )
    .map((entry) => entry.split(path.sep).join('/'))
    .filter(
      (entry) =>
        /\.tsx?$/.test(entry) &&
        !UI_EXCLUDED_RE.test(entry) &&
        !entry.split('/').includes('node_modules'),
    )
    .map((entry) => `${uiDir}/${entry}`);
}

/** Names of the directories under `plugins/` (files such as README.md are not plugins). */
export function listPlugins(root: string): string[] {
  const dir = path.join(root, PLUGINS_DIR);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => fs.statSync(path.join(dir, name)).isDirectory())
    .sort();
}

function listSourceFiles(root: string, plugins: string[]): string[] {
  return [
    ...listTsFiles(root, 'src'),
    ...plugins.flatMap((name) => [
      ...listTsFiles(root, `${PLUGINS_DIR}/${name}`, ['ui']),
      ...listPluginUiFiles(root, `${PLUGINS_DIR}/${name}/ui`),
    ]),
  ].sort();
}

/** Every relative import edge of the scan set under `root`, deduplicated. */
export function scanEdges(root: string): ImportEdge[] {
  const edges = new Map<string, ImportEdge>();
  for (const from of listSourceFiles(root, listPlugins(root))) {
    const source = fs.readFileSync(path.join(root, from), 'utf8');
    for (const specifier of importSpecifiers(source)) {
      const edge = { from, to: resolveSpecifier(root, from, specifier) };
      edges.set(edgeKey(edge), edge);
    }
  }
  return [...edges.values()];
}

/** Which bounded modules the edge violates, or an empty list when it is allowed. */
export function crossings(edge: ImportEdge, modules: string[]): string[] {
  const found: string[] = [];
  for (const name of modules) {
    const dir = `${MODULES_DIR}/${name}/`;
    if (edge.from.startsWith(dir)) {
      const allowed =
        edge.to.startsWith(dir) ||
        edge.to === CONTRACT_FILE ||
        edge.to.startsWith(HOST_DIR);
      if (!allowed) found.push(`outbound from bounded module "${name}"`);
    } else if (edge.to.startsWith(dir)) {
      const registration =
        edge.from === ENTRY_FILE && edge.to === `${dir}index.ts`;
      if (!registration) found.push(`inbound into bounded module "${name}"`);
    }
  }
  return found;
}

/** Which plugins the edge violates, or an empty list when it is allowed. No allowlist applies. */
export function pluginCrossings(edge: ImportEdge, plugins: string[]): string[] {
  const found: string[] = [];
  for (const name of plugins) {
    const dir = `${PLUGINS_DIR}/${name}/`;
    const uiDir = `${dir}ui/`;
    if (edge.from.startsWith(uiDir)) {
      const allowed =
        edge.to.startsWith(uiDir) || edge.to.startsWith(UI_HOST_DIR);
      if (!allowed) found.push(`outbound from the UI of plugin "${name}"`);
    } else if (edge.from.startsWith(dir)) {
      const allowed =
        (edge.to.startsWith(dir) && !edge.to.startsWith(uiDir)) ||
        edge.to === CONTRACT_FILE ||
        edge.to.startsWith(HOST_DIR);
      if (!allowed) found.push(`outbound from plugin "${name}"`);
    } else if (edge.to.startsWith(dir)) {
      found.push(`inbound into plugin "${name}"`);
    }
  }
  return found;
}

/** Validate the parsed allowlist JSON. Throws on malformed input. */
export function parseAllowlist(value: unknown): BoundaryAllowlist {
  const root = value as { modules?: unknown; edges?: unknown } | null;
  const isStringList = (list: unknown): list is string[] =>
    Array.isArray(list) && list.every((item) => typeof item === 'string');
  if (!root || !isStringList(root.modules) || !isStringList(root.edges)) {
    throw new Error(
      `${ALLOWLIST_PATH}: expected { "modules": ["name", ...], "edges": ["<importer> -> <imported>", ...] }`,
    );
  }
  return { modules: root.modules, edges: root.edges };
}

/** Full check of the repo at `root`; returns the failure messages (empty when clean). */
export function checkRepo(root: string): string[] {
  const allowlist = parseAllowlist(
    JSON.parse(fs.readFileSync(path.join(root, ALLOWLIST_PATH), 'utf8')),
  );
  const listed = new Set(allowlist.edges);
  const failures: string[] = [];
  const seen = new Set<string>();
  const plugins = listPlugins(root);
  for (const edge of scanEdges(root)) {
    const pluginReasons = pluginCrossings(edge, plugins);
    if (pluginReasons.length > 0) {
      failures.push(
        `${edge.from} imports ${edge.to}: ${pluginReasons.join(' and ')} crosses the module boundary. Reach core server code through src/modules/host/ and core UI through ui/src/plugin-host/ instead; plugin crossings are never allowlisted`,
      );
    }
    const reasons = crossings(edge, allowlist.modules);
    if (reasons.length === 0) continue;
    const key = edgeKey(edge);
    seen.add(key);
    if (!listed.has(key)) {
      failures.push(
        `${edge.from} imports ${edge.to}: ${reasons.join(' and ')} crosses the module boundary. Reach core through src/modules/host/ instead; new crossings are not added to ${ALLOWLIST_PATH}`,
      );
    }
  }
  const duplicates = new Set<string>();
  for (const entry of allowlist.edges) {
    if (duplicates.has(entry)) {
      failures.push(`${entry}: duplicate entry in ${ALLOWLIST_PATH}`);
    } else if (!seen.has(entry)) {
      failures.push(
        `${entry}: remove the stale entry from ${ALLOWLIST_PATH} (no such crossing exists any more)`,
      );
    }
    duplicates.add(entry);
  }
  return failures;
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dir, '..');
  let failures: string[];
  try {
    failures = checkRepo(root);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  if (failures.length > 0) {
    console.error(
      'Module boundary guard failed. Bounded modules and core may only meet through src/modules/host/ and src/modules/types.ts:',
    );
    for (const failure of failures) console.error(`  ${failure}`);
    process.exit(1);
  }
  console.log('Module boundary guard passed.');
}
