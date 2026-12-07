/* eslint-disable no-console */
/**
 * Plugin repositories in task worktrees.
 *
 * Plugins are git-ignored directories `plugins/<name>/` of the main checkout,
 * each its own git repository, so a task worktree never contains them. This
 * tool gives a task worktree its own clone of every plugin repository, on the
 * task branch, and reports their changes in the format of the CarapaBox
 * linked-repository hooks (`CARAPA_HOOK_RESULT=<json>`).
 *
 * Run from a task worktree root:  bun scripts/worktree-plugins.ts <command>
 *
 *   materialize  clone the plugin repositories into the worktree, write the manifest
 *   inspect      print the changes of the clones (with the manifest's base_sha)
 *                as CARAPA_HOOK_RESULT; in the main checkout, every plugin
 *                repository that has at least one commit, with its uncommitted
 *                changes, the number of unpushed commits and the remote its
 *                current branch tracks
 *   commit       commit the clones' changes and import the task branch into the sources
 *   pre-merge    check that the task branches merge cleanly into the sources
 *   merge        merge the task branches into the sources' current (base) branch
 *   cleanup      delete the task branch in the sources, remove the clones and the manifest
 *
 * Environment: WT_BRANCH (task branch, default the worktree's current branch),
 * WT_ACTION (cleanup only, default `remove`), WT_COMMIT_MESSAGE (commit only).
 * The tool never fetches from or pushes to a remote; `commit` and `merge` write
 * only to the local source repositories and never change their current branch.
 *
 * See docs/MODULES.md, "Plugin repositories in task worktrees".
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const SHA_RE = /^[0-9a-f]{40,64}$/;
const MANIFEST_PATH = 'plugins/.carapa-worktree-repositories.json';
const CLEANUP_ACTIONS = new Set([
  'merge',
  'archive',
  'cleanup',
  'remove',
  'reset',
]);

interface ManifestRepository {
  name: string;
  path: string;
  source: string;
  branch: string;
  base: string;
  base_sha: string;
}

interface Manifest {
  version: 1;
  branch: string;
  repositories: ManifestRepository[];
}

interface FileChange {
  path: string;
  additions: number;
  deletions: number;
}

interface Context {
  root: string;
  main: string;
  isMain: boolean;
}

class Fatal extends Error {}

function fatal(message: string): never {
  throw new Fatal(message);
}

interface GitResult {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
}

function git(cwd: string, args: string[]): GitResult {
  const proc = Bun.spawnSync(['git', '-C', cwd, ...args], {
    // Optional locks off: a read-only `git status` must not refresh the index.
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  });
  return {
    ok: proc.exitCode === 0,
    code: proc.exitCode ?? -1,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

/** Run git, return trimmed stdout, fail the tool when git fails. */
function gitText(cwd: string, args: string[]): string {
  const result = git(cwd, args);
  if (!result.ok) {
    fatal(`git ${args.join(' ')} failed in ${cwd}: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

function lstatOrNull(target: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/** True when `dir` is the top level of its own git repository. */
function isRepositoryTop(dir: string): boolean {
  const top = git(dir, ['rev-parse', '--show-toplevel']);
  return top.ok && realpathSync(top.stdout.trim()) === realpathSync(dir);
}

/** First worktree whose path is not inside a `.worktrees/` directory. */
function mainCheckout(root: string): string {
  for (const line of gitText(root, ['worktree', 'list', '--porcelain']).split(
    '\n',
  )) {
    if (!line.startsWith('worktree ')) continue;
    const worktreePath = line.slice('worktree '.length);
    if (!worktreePath.includes('/.worktrees/')) return worktreePath;
  }
  return fatal('cannot find the main checkout');
}

function createContext(): Context {
  const root = realpathSync(
    gitText(process.cwd(), ['rev-parse', '--show-toplevel']),
  );
  const main = realpathSync(mainCheckout(root));
  return { root, main, isMain: main === root };
}

function taskBranch(ctx: Context): string {
  const branch =
    process.env.WT_BRANCH?.trim() ||
    gitText(ctx.root, ['branch', '--show-current']);
  if (!branch) fatal('no task branch: set WT_BRANCH (detached HEAD)');
  if (!BRANCH_RE.test(branch) || branch.startsWith('-')) {
    fatal(`invalid task branch: ${branch}`);
  }
  return branch;
}

/** The worktree's `plugins/` must be a real directory inside the worktree. */
function assertPluginsDir(ctx: Context): string {
  const pluginsDir = path.join(ctx.root, 'plugins');
  if (lstatOrNull(pluginsDir) && realpathSync(pluginsDir) !== pluginsDir) {
    fatal(`${pluginsDir} is not a plain directory of the worktree`);
  }
  return pluginsDir;
}

function parseManifest(text: string, branch: string): Manifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fatal(`${MANIFEST_PATH} is not valid JSON`);
  }
  const record = parsed as Partial<Manifest> | null;
  if (
    !record ||
    record.version !== 1 ||
    typeof record.branch !== 'string' ||
    !Array.isArray(record.repositories)
  ) {
    fatal(`${MANIFEST_PATH} has an unsupported shape`);
  }
  if (record.branch !== branch) {
    fatal(`${MANIFEST_PATH} belongs to branch ${record.branch}, not ${branch}`);
  }
  const seen = new Set<string>();
  for (const repo of record.repositories as Partial<ManifestRepository>[]) {
    if (
      !repo ||
      typeof repo.name !== 'string' ||
      !NAME_RE.test(repo.name) ||
      repo.path !== `plugins/${repo.name}` ||
      typeof repo.source !== 'string' ||
      repo.branch !== branch ||
      typeof repo.base !== 'string' ||
      !repo.base ||
      typeof repo.base_sha !== 'string' ||
      !SHA_RE.test(repo.base_sha) ||
      seen.has(repo.name)
    ) {
      fatal(`${MANIFEST_PATH} has an invalid repository entry`);
    }
    seen.add(repo.name);
  }
  return record as Manifest;
}

/** The validated manifest, or null when the worktree has none. */
function loadManifest(ctx: Context): Manifest | null {
  const file = path.join(ctx.root, MANIFEST_PATH);
  if (!lstatOrNull(file)) return null;
  if (ctx.isMain) fatal(`${MANIFEST_PATH} must not exist in the main checkout`);
  return parseManifest(readFileSync(file, 'utf8'), taskBranch(ctx));
}

function writeManifest(ctx: Context, manifest: Manifest): void {
  const file = path.join(ctx.root, MANIFEST_PATH);
  const tmp = `${file}.tmp`;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`);
  renameSync(tmp, file);
}

function sourcePath(ctx: Context, name: string): string {
  return path.join(ctx.main, 'plugins', name);
}

interface PluginSource {
  name: string;
  source: string;
  base: string;
}

/** Plugin repositories of the main checkout (top levels of their own repository). */
function listPluginRepositories(
  ctx: Context,
): { name: string; source: string }[] {
  const pluginsDir = path.join(ctx.main, 'plugins');
  if (!existsSync(pluginsDir)) return [];
  return readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && NAME_RE.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => ({
      name: entry.name,
      source: path.join(pluginsDir, entry.name),
    }))
    .filter(({ source }) => isRepositoryTop(source));
}

/** Plugin repositories of the main checkout that can be cloned. */
function discoverPlugins(ctx: Context): PluginSource[] {
  const found: PluginSource[] = [];
  for (const { name, source } of listPluginRepositories(ctx)) {
    const base = gitText(source, ['branch', '--show-current']);
    if (!base) {
      console.error(
        `worktree-plugins: skipping plugins/${name}: detached HEAD`,
      );
      continue;
    }
    found.push({ name, source, base });
  }
  return found;
}

function removeEntry(target: string): void {
  const stat = lstatOrNull(target);
  if (!stat) return;
  if (stat.isDirectory()) rmSync(target, { recursive: true, force: true });
  else unlinkSync(target);
}

function cloneInto(
  ctx: Context,
  plugin: PluginSource,
  target: string,
  branch: string,
): string {
  try {
    gitText(ctx.root, [
      'clone',
      '--no-hardlinks',
      '--no-checkout',
      plugin.source,
      target,
    ]);
    gitText(target, ['checkout', '-b', branch, `origin/${plugin.base}`]);
    for (const key of ['user.name', 'user.email']) {
      const value = git(plugin.source, ['config', '--local', '--get', key]);
      if (value.ok && value.stdout.trim()) {
        gitText(target, ['config', key, value.stdout.trim()]);
      }
    }
    return gitText(target, ['rev-parse', `origin/${plugin.base}`]);
  } catch (err) {
    rmSync(target, { recursive: true, force: true });
    throw err;
  }
}

function materialize(ctx: Context): void {
  if (ctx.isMain) {
    fatal('materialize must run in a task worktree, not in the main checkout');
  }
  const branch = taskBranch(ctx);
  const previous = loadManifest(ctx);
  const pluginsDir = assertPluginsDir(ctx);
  const plugins = discoverPlugins(ctx);

  // Decide for every repository before touching anything.
  const toClone = new Set<string>();
  for (const plugin of plugins) {
    const target = path.join(pluginsDir, plugin.name);
    const stat = lstatOrNull(target);
    if (!stat || stat.isSymbolicLink()) {
      toClone.add(plugin.name);
    } else if (stat.isDirectory() && isRepositoryTop(target)) {
      const current = gitText(target, ['branch', '--show-current']);
      if (current !== branch) {
        fatal(
          `plugins/${plugin.name} is a clone on ${current || 'a detached HEAD'}, not ${branch}`,
        );
      }
    } else {
      fatal(`plugins/${plugin.name} exists and is not a clone`);
    }
  }

  mkdirSync(pluginsDir, { recursive: true });
  const repositories: ManifestRepository[] = [];
  try {
    for (const plugin of plugins) {
      const target = path.join(pluginsDir, plugin.name);
      const prior = previous?.repositories.find((r) => r.name === plugin.name);
      let base = plugin.base;
      let baseSha: string;
      if (toClone.has(plugin.name)) {
        removeEntry(target);
        baseSha = cloneInto(ctx, plugin, target, branch);
      } else if (prior) {
        base = prior.base;
        baseSha = prior.base_sha;
      } else {
        baseSha = gitText(target, ['rev-parse', `origin/${plugin.base}`]);
      }
      repositories.push({
        name: plugin.name,
        path: `plugins/${plugin.name}`,
        source: plugin.source,
        branch,
        base,
        base_sha: baseSha,
      });
    }
  } finally {
    // Keep clones that are no longer discoverable (for example a source that
    // is now on a detached HEAD) listed, so inspect and cleanup still see them.
    for (const prior of previous?.repositories ?? []) {
      if (
        !repositories.some((r) => r.name === prior.name) &&
        lstatOrNull(path.join(ctx.root, prior.path))
      ) {
        repositories.push(prior);
      }
    }
    repositories.sort((a, b) => a.name.localeCompare(b.name));
    writeManifest(ctx, { version: 1, branch, repositories });
  }
}

function parseNumstat(line: string): { additions: number; deletions: number } {
  const [added, deleted] = line.split('\t');
  return { additions: Number(added) || 0, deletions: Number(deleted) || 0 };
}

function printResult(repositories: Record<string, unknown>[]): void {
  console.log(`CARAPA_HOOK_RESULT=${JSON.stringify({ repositories })}`);
}

/** Diff arguments that prefix paths with `plugins/<name>/`. */
function prefixedDiffArgs(repo: { name: string }): string[] {
  const prefix = `plugins/${repo.name}/`;
  return [
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    `--src-prefix=a/${prefix}`,
    `--dst-prefix=b/${prefix}`,
  ];
}

/** Files and patch of `base_sha` against the working tree, or against `to`. */
function trackedChanges(
  repo: Pick<ManifestRepository, 'name' | 'base_sha'>,
  cwd: string,
  to?: string,
): { files: FileChange[]; patch: string } {
  const prefix = `plugins/${repo.name}/`;
  const diffArgs = prefixedDiffArgs(repo);
  const revisions = to ? [repo.base_sha, to] : [repo.base_sha];
  const files: FileChange[] = [];
  for (const record of gitText(cwd, [
    ...diffArgs,
    '--numstat',
    '-z',
    ...revisions,
  ])
    .split('\0')
    .filter(Boolean)) {
    const second = record.indexOf('\t', record.indexOf('\t') + 1);
    files.push({
      path: prefix + record.slice(second + 1),
      ...parseNumstat(record),
    });
  }
  return { files, patch: git(cwd, [...diffArgs, ...revisions]).stdout };
}

/** Untracked files of `clone` as `/dev/null` diffs with prefixed paths. */
function untrackedChanges(
  repo: { name: string },
  clone: string,
): { files: FileChange[]; patch: string } {
  const prefix = `plugins/${repo.name}/`;
  const diffArgs = prefixedDiffArgs(repo);
  const files: FileChange[] = [];
  let patch = '';
  const untracked = git(clone, [
    'ls-files',
    '--others',
    '--exclude-standard',
    '-z',
  ])
    .stdout.split('\0')
    // Nested repositories are listed as directories and cannot be diffed.
    .filter((file) => file && !file.endsWith('/'));
  for (const file of untracked) {
    const noIndex = [...diffArgs, '--no-index'];
    // `git diff --no-index` exits 1 when the files differ.
    const counts = git(clone, [
      ...noIndex,
      '--numstat',
      '--',
      '/dev/null',
      file,
    ]);
    files.push({ path: prefix + file, ...parseNumstat(counts.stdout) });
    patch += git(clone, [...noIndex, '--', '/dev/null', file]).stdout;
  }
  return { files, patch };
}

function inspectRepository(
  repo: ManifestRepository,
  clone: string,
): Record<string, unknown> | null {
  const head = gitText(clone, ['rev-parse', 'HEAD']);
  const status = gitText(clone, ['status', '--porcelain']);
  if (head === repo.base_sha && !status) return null;

  const tracked = trackedChanges(repo, clone);
  const untracked = untrackedChanges(repo, clone);

  return {
    name: repo.name,
    path: repo.path,
    base: repo.base,
    branch: repo.branch,
    head,
    base_sha: repo.base_sha,
    files: [...tracked.files, ...untracked.files],
    patch: tracked.patch + untracked.patch,
  };
}

/**
 * Main checkout: report a plugin repository with at least one commit, also
 * when it is clean and fully pushed. Reads local state only and writes
 * nothing. `remote_name`/`remote_url` are the remote the current branch
 * tracks (or `origin` without an upstream), read from the local
 * configuration; both are omitted on a detached HEAD or when no remote
 * exists.
 */
function inspectSource(
  name: string,
  source: string,
): Record<string, unknown> | null {
  const head = git(source, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  if (!head.ok) return null;
  const branch = gitText(source, ['branch', '--show-current']);
  // `@{upstream}` does not resolve on a detached HEAD or without an upstream.
  const upstream = git(source, [
    'rev-parse',
    '--verify',
    '--quiet',
    '@{upstream}',
  ]);
  const ahead = upstream.ok
    ? Number(gitText(source, ['rev-list', '--count', '@{upstream}..HEAD']))
    : undefined;
  const remote = trackedRemote(source, branch);

  const repo = { name, base_sha: 'HEAD' };
  const tracked = trackedChanges(repo, source);
  const untracked = untrackedChanges(repo, source);
  return {
    name,
    path: `plugins/${name}`,
    branch: branch || 'HEAD',
    base: 'HEAD',
    head: head.stdout.trim(),
    files: [...tracked.files, ...untracked.files],
    patch: tracked.patch + untracked.patch,
    ...(ahead === undefined ? {} : { ahead }),
    ...(remote ? { remote_name: remote.name, remote_url: remote.url } : {}),
  };
}

/**
 * The remote the current branch tracks, or `origin` when the branch has no
 * upstream. Both fields are omitted on a detached HEAD or when neither the
 * tracked remote nor `origin` has a configured URL.
 */
function trackedRemote(
  source: string,
  branch: string,
): { name: string; url: string } | undefined {
  if (!branch) return undefined;
  const configured = git(source, [
    'config',
    '--local',
    '--get',
    `branch.${branch}.remote`,
  ]);
  const name =
    configured.ok && configured.stdout.trim()
      ? configured.stdout.trim()
      : 'origin';
  const url = git(source, ['config', '--local', '--get', `remote.${name}.url`]);
  if (!url.ok || !url.stdout.trim()) return undefined;
  return { name, url: url.stdout.trim() };
}

/** The listed repositories that are clones; others are reported and skipped. */
function listClones(
  ctx: Context,
  manifest: Manifest | null,
): { repo: ManifestRepository; clone: string }[] {
  const clones: { repo: ManifestRepository; clone: string }[] = [];
  for (const repo of manifest?.repositories ?? []) {
    const clone = path.join(ctx.root, repo.path);
    const stat = lstatOrNull(clone);
    if (!stat?.isDirectory() || !isRepositoryTop(clone)) {
      console.error(`worktree-plugins: ${repo.path} is not a clone, skipped`);
      continue;
    }
    clones.push({ repo, clone });
  }
  return clones;
}

function inspect(ctx: Context): void {
  const repositories: Record<string, unknown>[] = [];
  if (ctx.isMain) {
    for (const { name, source } of listPluginRepositories(ctx)) {
      const entry = inspectSource(name, source);
      if (entry) repositories.push(entry);
    }
    printResult(repositories);
    return;
  }
  for (const { repo, clone } of listClones(ctx, loadManifest(ctx))) {
    const entry = inspectRepository(repo, clone);
    if (entry) repositories.push(entry);
  }
  printResult(repositories);
}

function commit(ctx: Context): void {
  const clones = listClones(ctx, loadManifest(ctx));
  for (const { repo, clone } of clones) {
    if (gitText(clone, ['ls-files', '-u'])) {
      fatal(`CONFLICT (linked ${repo.name}): unmerged files remain`);
    }
  }
  const message =
    process.env.WT_COMMIT_MESSAGE?.trim() || `feat: ${taskBranch(ctx)}`;
  const repositories: Record<string, unknown>[] = [];
  for (const { repo, clone } of clones) {
    const dirty = Boolean(gitText(clone, ['status', '--porcelain']));
    if (dirty) {
      gitText(clone, ['add', '-A']);
      gitText(clone, ['commit', '-m', message]);
    }
    const head = gitText(clone, ['rev-parse', 'HEAD']);
    if (head === repo.base_sha) continue;
    const source = sourcePath(ctx, repo.name);
    if (!lstatOrNull(source) || !isRepositoryTop(source)) {
      fatal(`linked repository ${repo.name} has no source repository`);
    }
    // Git refuses to update the source's current branch; that is an error.
    const ref = `refs/heads/${repo.branch}`;
    gitText(source, ['fetch', '--no-tags', clone, `+${ref}:${ref}`]);
    repositories.push({ name: repo.name, head, dirty });
  }
  printResult(repositories);
}

interface PendingMerge {
  repo: ManifestRepository;
  source: string;
}

/** Check every clone whose task branch is ahead of its base in the source. */
function pendingMerges(
  ctx: Context,
  manifest: Manifest | null,
): PendingMerge[] {
  const pending: PendingMerge[] = [];
  for (const repo of manifest?.repositories ?? []) {
    // A clone that exists and whose HEAD equals base_sha carries none of this
    // worktree's changes anymore (it was reset after its branch was
    // imported): skip it even when its source still holds the task branch.
    const clone = path.join(ctx.root, repo.path);
    if (lstatOrNull(clone)?.isDirectory() && isRepositoryTop(clone)) {
      const head = git(clone, ['rev-parse', 'HEAD']);
      if (head.ok && head.stdout.trim() === repo.base_sha) continue;
    }
    const source = sourcePath(ctx, repo.name);
    if (!lstatOrNull(source) || !isRepositoryTop(source)) continue;
    const ref = `refs/heads/${repo.branch}`;
    if (!git(source, ['show-ref', '--verify', '--quiet', ref]).ok) continue;
    if (
      Number(gitText(source, ['rev-list', '--count', `${repo.base}..${ref}`])) <
      1
    ) {
      continue;
    }
    const current = gitText(source, ['branch', '--show-current']);
    if (current !== repo.base) {
      fatal(
        `[env] linked repository ${repo.name} is on ${current || 'a detached HEAD'}, expected ${repo.base}`,
      );
    }
    if (gitText(source, ['status', '--porcelain'])) {
      fatal(`[env] linked repository ${repo.name} default checkout is dirty`);
    }
    const tree = git(source, ['merge-tree', '--write-tree', repo.base, ref]);
    if (!tree.ok) {
      fatal(
        `CONFLICT (linked ${repo.name}): ${`${tree.stdout}${tree.stderr}`.trim()}`,
      );
    }
    pending.push({ repo, source });
  }
  return pending;
}

function preMerge(ctx: Context): void {
  pendingMerges(ctx, loadManifest(ctx));
  printResult([]);
}

function merge(ctx: Context): void {
  const repositories: Record<string, unknown>[] = [];
  for (const { repo, source } of pendingMerges(ctx, loadManifest(ctx))) {
    const merged = git(source, [
      'merge',
      '--no-ff',
      repo.branch,
      '-m',
      `merge: ${repo.branch}`,
    ]);
    if (!merged.ok) {
      git(source, ['merge', '--abort']);
      fatal(
        `CONFLICT (linked ${repo.name}): ${`${merged.stdout}${merged.stderr}`.trim()}`,
      );
    }
    repositories.push({
      name: repo.name,
      path: repo.path,
      localRepo: source,
      base: repo.base,
      branch: repo.branch,
      merge_commit: gitText(source, ['rev-parse', 'HEAD']),
      ...trackedChanges(repo, source, repo.branch),
    });
  }
  printResult(repositories);
}

function cleanup(ctx: Context): void {
  const manifest = loadManifest(ctx);
  if (!manifest) return;
  const action = process.env.WT_ACTION?.trim() || 'remove';
  if (!CLEANUP_ACTIONS.has(action)) {
    console.error(`worktree-plugins: cleanup ignores action ${action}`);
    return;
  }
  const pluginsDir = assertPluginsDir(ctx);

  for (const repo of manifest.repositories) {
    const source = sourcePath(ctx, repo.name);
    if (!lstatOrNull(source) || !isRepositoryTop(source)) continue;
    const ref = `refs/heads/${manifest.branch}`;
    if (!git(source, ['show-ref', '--verify', '--quiet', ref]).ok) continue;
    if (gitText(source, ['branch', '--show-current']) === manifest.branch) {
      continue;
    }
    gitText(source, ['branch', '-D', manifest.branch]);
  }
  for (const repo of manifest.repositories) {
    removeEntry(path.join(pluginsDir, repo.name));
  }
  removeEntry(path.join(ctx.root, MANIFEST_PATH));
}

const COMMANDS: Record<string, (ctx: Context) => void> = {
  materialize,
  inspect,
  commit,
  'pre-merge': preMerge,
  merge,
  cleanup,
};

function main(): number {
  const command = process.argv[2] ?? '';
  const run = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!run || process.argv.length > 3) {
    console.error(
      'Usage: bun scripts/worktree-plugins.ts <materialize|inspect|commit|pre-merge|merge|cleanup>',
    );
    return 2;
  }
  try {
    run(createContext());
    return 0;
  } catch (err) {
    if (!(err instanceof Fatal)) throw err;
    console.error(`worktree-plugins: ${err.message}`);
    return 1;
  }
}

process.exit(main());
