import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const TOOL = path.resolve(import.meta.dir, 'worktree-plugins.ts');
const MANIFEST = 'plugins/.carapa-worktree-repositories.json';
const EMPTY_RESULT = 'CARAPA_HOOK_RESULT={"repositories":[]}';

// Explicit environment: no inherited GIT_* state, no global git config.
const BASE_ENV: Record<string, string> = {
  PATH: process.env.PATH ?? '',
  HOME: tmpdir(),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test',
};

function git(cwd: string, ...args: string[]): string {
  const proc = Bun.spawnSync(['git', '-C', cwd, ...args], { env: BASE_ENV });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')}: ${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

function initRepo(dir: string, file: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'develop');
  writeFileSync(path.join(dir, file), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
}

function run(cwd: string, args: string[], env: Record<string, string> = {}) {
  const proc = Bun.spawnSync([process.execPath, TOOL, ...args], {
    cwd,
    env: { ...BASE_ENV, ...env },
  });
  return {
    code: proc.exitCode,
    out: proc.stdout.toString().trim(),
    err: proc.stderr.toString(),
  };
}

describe('worktree-plugins', () => {
  let tmp: string;
  let main: string;
  let wt: string;
  let demo: string;

  const manifest = () =>
    JSON.parse(readFileSync(path.join(wt, MANIFEST), 'utf8'));

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'worktree-plugins-')));
    main = path.join(tmp, 'board');
    initRepo(main, 'a.txt');
    mkdirSync(path.join(main, 'plugins'));
    writeFileSync(
      path.join(main, '.gitignore'),
      'plugins/*\n!plugins/README.md\n',
    );
    writeFileSync(path.join(main, 'plugins/README.md'), 'plugins\n');
    git(main, 'add', '.');
    git(main, 'commit', '-q', '-m', 'plugins');
    demo = path.join(main, 'plugins/demo');
    initRepo(demo, 'index.ts');
    git(demo, 'config', 'user.name', 'Demo Plugin');
    git(demo, 'config', 'user.email', 'demo@example.test');
    mkdirSync(path.join(main, 'plugins/plain'));
    writeFileSync(path.join(main, 'plugins/plain/x.txt'), 'x\n');
    initRepo(path.join(main, 'plugins/Bad_Name'), 'b.txt');
    git(main, 'worktree', 'add', '-q', '-b', 'feat', '.worktrees/feat');
    wt = path.join(main, '.worktrees/feat');
  });

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  test('without a manifest inspect is empty and cleanup changes nothing', () => {
    const before = readdirSync(path.join(wt, 'plugins')).sort();
    expect(run(wt, ['inspect'])).toMatchObject({ code: 0, out: EMPTY_RESULT });
    expect(run(wt, ['cleanup'])).toMatchObject({ code: 0 });
    expect(readdirSync(path.join(wt, 'plugins')).sort()).toEqual(before);
  });

  test('materialize clones only valid plugin repositories on the task branch', () => {
    expect(run(wt, ['materialize']).code).toBe(0);
    const clone = path.join(wt, 'plugins/demo');
    expect(existsSync(path.join(wt, 'plugins/plain'))).toBe(false);
    expect(existsSync(path.join(wt, 'plugins/Bad_Name'))).toBe(false);
    expect(git(clone, 'branch', '--show-current')).toBe('feat');
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(
      git(demo, 'rev-parse', 'develop'),
    );
    expect(git(clone, 'config', 'user.name')).toBe('Demo Plugin');
    expect(git(clone, 'config', 'user.email')).toBe('demo@example.test');
    expect(manifest()).toEqual({
      version: 1,
      branch: 'feat',
      repositories: [
        {
          name: 'demo',
          path: 'plugins/demo',
          source: demo,
          branch: 'feat',
          base: 'develop',
          base_sha: git(demo, 'rev-parse', 'develop'),
        },
      ],
    });
  });

  test('a second materialize keeps edits and the original base_sha', () => {
    run(wt, ['materialize']);
    const baseSha = manifest().repositories[0].base_sha;
    writeFileSync(path.join(wt, 'plugins/demo/index.ts'), 'edited\n');
    writeFileSync(path.join(demo, 'later.ts'), 'later\n');
    git(demo, 'add', '.');
    git(demo, 'commit', '-q', '-m', 'later');
    expect(run(wt, ['materialize']).code).toBe(0);
    expect(readFileSync(path.join(wt, 'plugins/demo/index.ts'), 'utf8')).toBe(
      'edited\n',
    );
    expect(manifest().repositories[0].base_sha).toBe(baseSha);
  });

  test('materialize refuses a clone on another branch and leaves it alone', () => {
    run(wt, ['materialize']);
    const clone = path.join(wt, 'plugins/demo');
    git(clone, 'checkout', '-q', '-b', 'other');
    const result = run(wt, ['materialize']);
    expect(result.code).toBe(1);
    expect(git(clone, 'branch', '--show-current')).toBe('other');
  });

  test('a detached-HEAD source is skipped and not listed', () => {
    const detached = path.join(main, 'plugins/detached');
    initRepo(detached, 'd.txt');
    git(detached, 'checkout', '-q', '--detach');
    const result = run(wt, ['materialize']);
    expect(result.code).toBe(0);
    expect(result.err).toContain('plugins/detached');
    expect(existsSync(path.join(wt, 'plugins/detached'))).toBe(false);
    expect(
      manifest().repositories.map((r: { name: string }) => r.name),
    ).toEqual(['demo']);
  });

  test('inspect reports tracked and untracked changes with plugin-prefixed paths', () => {
    run(wt, ['materialize']);
    writeFileSync(path.join(wt, 'plugins/demo/index.ts'), 'one\ntwo\n');
    writeFileSync(path.join(wt, 'plugins/demo/new.ts'), 'a\nb\nc\n');
    const result = run(wt, ['inspect']);
    expect(result.code).toBe(0);
    const { repositories } = JSON.parse(
      result.out.replace('CARAPA_HOOK_RESULT=', ''),
    );
    expect(repositories).toHaveLength(1);
    const [repo] = repositories;
    expect(repo).toMatchObject({
      name: 'demo',
      path: 'plugins/demo',
      base: 'develop',
      branch: 'feat',
    });
    expect(repo.files).toEqual([
      { path: 'plugins/demo/index.ts', additions: 1, deletions: 0 },
      { path: 'plugins/demo/new.ts', additions: 3, deletions: 0 },
    ]);
    expect(repo.patch).toContain('a/plugins/demo/index.ts');
    expect(repo.patch).toContain('b/plugins/demo/new.ts');
    expect(repo.base_sha).toBe(manifest().repositories[0].base_sha);
  });

  test('a manifest of another branch is refused', () => {
    run(wt, ['materialize']);
    expect(run(wt, ['inspect'], { WT_BRANCH: 'other' }).code).toBe(1);
  });

  test('cleanup deletes the source branch, the clone and the manifest only', () => {
    run(wt, ['materialize']);
    git(demo, 'branch', 'feat');
    expect(run(wt, ['cleanup'], { WT_ACTION: 'remove' }).code).toBe(0);
    expect(git(demo, 'branch', '--list', 'feat')).toBe('');
    expect(existsSync(path.join(wt, 'plugins/demo'))).toBe(false);
    expect(existsSync(path.join(wt, MANIFEST))).toBe(false);
    expect(existsSync(path.join(wt, 'plugins/README.md'))).toBe(true);
  });

  test('materialize refuses to run in the main checkout', () => {
    expect(run(main, ['materialize']).code).toBe(1);
    expect(existsSync(path.join(main, MANIFEST))).toBe(false);
  });

  const parse = (out: string) =>
    JSON.parse(out.replace('CARAPA_HOOK_RESULT=', '')).repositories;

  /** Materialize, edit index.ts in the clone and run commit. */
  function committed() {
    run(wt, ['materialize']);
    writeFileSync(path.join(wt, 'plugins/demo/index.ts'), 'task\n');
    return run(wt, ['commit'], { WT_COMMIT_MESSAGE: 'feat: demo' });
  }

  test('commit, pre-merge and merge without a manifest print an empty result', () => {
    const refs = git(demo, 'for-each-ref');
    for (const command of ['commit', 'pre-merge', 'merge']) {
      expect(run(wt, [command])).toMatchObject({ code: 0, out: EMPTY_RESULT });
    }
    expect(git(demo, 'for-each-ref')).toBe(refs);
  });

  test('commit commits the clone and imports the branch without touching the source checkout', () => {
    const result = committed();
    const clone = path.join(wt, 'plugins/demo');
    expect(result.code).toBe(0);
    expect(git(clone, 'log', '-1', '--format=%s')).toBe('feat: demo');
    expect(git(demo, 'rev-parse', 'feat')).toBe(
      git(clone, 'rev-parse', 'HEAD'),
    );
    expect(git(demo, 'branch', '--show-current')).toBe('develop');
    expect(git(demo, 'status', '--porcelain')).toBe('');
    expect(parse(result.out)).toEqual([
      { name: 'demo', head: git(clone, 'rev-parse', 'HEAD'), dirty: true },
    ]);
  });

  test('pre-merge refuses a dirty source and a source on another branch', () => {
    committed();
    writeFileSync(path.join(demo, 'stray.txt'), 'x\n');
    const dirty = run(wt, ['pre-merge']);
    expect(dirty.code).toBe(1);
    expect(dirty.err).toContain(
      '[env] linked repository demo default checkout is dirty',
    );
    rmSync(path.join(demo, 'stray.txt'));
    git(demo, 'checkout', '-q', '-b', 'other');
    const moved = run(wt, ['pre-merge']);
    expect(moved.code).toBe(1);
    expect(moved.err).toContain(
      '[env] linked repository demo is on other, expected develop',
    );
  });

  test('pre-merge reports a conflict with the source base branch', () => {
    committed();
    writeFileSync(path.join(demo, 'index.ts'), 'develop\n');
    git(demo, 'commit', '-qam', 'diverge');
    const result = run(wt, ['pre-merge']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('CONFLICT (linked demo)');
    expect(git(demo, 'rev-list', '--count', 'develop..feat')).toBe('1');
  });

  test('merge merges the task branch into the source base branch', () => {
    committed();
    const result = run(wt, ['merge']);
    expect(result.code).toBe(0);
    const head = git(demo, 'rev-parse', 'HEAD');
    expect(git(demo, 'branch', '--show-current')).toBe('develop');
    expect(git(demo, 'rev-parse', 'HEAD^2')).toBe(
      git(demo, 'rev-parse', 'feat'),
    );
    const [entry] = parse(result.out);
    expect(entry).toMatchObject({
      name: 'demo',
      path: 'plugins/demo',
      localRepo: demo,
      base: 'develop',
      branch: 'feat',
      merge_commit: head,
    });
    expect(entry.files).toEqual([
      { path: 'plugins/demo/index.ts', additions: 1, deletions: 1 },
    ]);
  });

  test('merge run again prints an empty list and changes nothing', () => {
    committed();
    run(wt, ['merge']);
    const refs = git(demo, 'for-each-ref');
    expect(run(wt, ['merge'])).toMatchObject({ code: 0, out: EMPTY_RESULT });
    expect(git(demo, 'for-each-ref')).toBe(refs);
  });

  test('pre-merge and merge skip a clone reset to base_sha after its branch was imported', () => {
    // commit imports the task branch into the source repository.
    const result = committed();
    expect(result.code).toBe(0);
    expect(git(demo, 'branch', '--list', 'feat')).toBe('feat');
    const baseHead = git(demo, 'rev-parse', 'develop');
    // The clone is reset to the manifest's base_sha; the source still holds
    // the imported task branch ahead of base.
    const clone = path.join(wt, 'plugins/demo');
    const baseSha = manifest().repositories[0].base_sha;
    git(clone, 'reset', '--hard', baseSha);
    git(clone, 'clean', '-fd');
    expect(git(clone, 'rev-parse', 'HEAD')).toBe(baseSha);
    expect(run(wt, ['inspect'])).toMatchObject({ code: 0, out: EMPTY_RESULT });
    expect(run(wt, ['pre-merge'])).toMatchObject({
      code: 0,
      out: EMPTY_RESULT,
    });
    expect(run(wt, ['merge'])).toMatchObject({ code: 0, out: EMPTY_RESULT });
    // The source's base branch is where it was; the imported branch stays.
    expect(git(demo, 'rev-parse', 'develop')).toBe(baseHead);
    expect(git(demo, 'branch', '--list', 'feat')).toBe('feat');
  });

  describe('main-checkout inspect', () => {
    test('reports a clean, fully pushed repository with its origin remote and writes nothing', () => {
      git(demo, 'remote', 'add', 'origin', 'https://example.test/demo.git');
      const refs = git(demo, 'for-each-ref');
      const result = run(main, ['inspect']);
      expect(result.code).toBe(0);
      const [entry] = parse(result.out);
      expect(entry).toMatchObject({
        name: 'demo',
        path: 'plugins/demo',
        base: 'HEAD',
        branch: 'develop',
        head: git(demo, 'rev-parse', 'HEAD'),
        files: [],
        patch: '',
        remote_name: 'origin',
        remote_url: 'https://example.test/demo.git',
      });
      expect(entry).not.toHaveProperty('ahead');
      // Read-only: no refs created, no files written.
      expect(git(demo, 'for-each-ref')).toBe(refs);
      expect(git(demo, 'status', '--porcelain')).toBe('');
    });

    test('reports the remote the current branch tracks, not origin', () => {
      git(demo, 'remote', 'add', 'origin', 'https://example.test/origin.git');
      git(demo, 'remote', 'add', 'upstream', 'https://example.test/up.git');
      git(demo, 'config', 'branch.develop.remote', 'upstream');
      git(demo, 'config', 'branch.develop.merge', 'refs/heads/develop');
      // Without a fetch the remote-tracking ref does not exist yet; create it
      // so @{upstream} resolves and the ahead count is reported.
      git(
        demo,
        'update-ref',
        'refs/remotes/upstream/develop',
        git(demo, 'rev-parse', 'HEAD'),
      );
      const [entry] = parse(run(main, ['inspect']).out);
      expect(entry).toMatchObject({
        remote_name: 'upstream',
        remote_url: 'https://example.test/up.git',
        ahead: 0,
      });
    });

    test('omits the remote fields when the repository has no remote', () => {
      const [entry] = parse(run(main, ['inspect']).out);
      expect(entry).toMatchObject({ name: 'demo', branch: 'develop' });
      expect(entry).not.toHaveProperty('remote_name');
      expect(entry).not.toHaveProperty('remote_url');
    });

    test('reports a detached-HEAD repository as branch HEAD without remote fields', () => {
      git(demo, 'remote', 'add', 'origin', 'https://example.test/demo.git');
      git(demo, 'checkout', '-q', '--detach');
      const [entry] = parse(run(main, ['inspect']).out);
      expect(entry).toMatchObject({ name: 'demo', branch: 'HEAD' });
      expect(entry).not.toHaveProperty('remote_name');
      expect(entry).not.toHaveProperty('remote_url');
    });

    test('skips repositories without commits, invalid names and plain directories', () => {
      const empty = path.join(main, 'plugins/empty');
      mkdirSync(empty);
      git(empty, 'init', '-q', '-b', 'develop');
      const names = parse(run(main, ['inspect']).out).map(
        (r: { name: string }) => r.name,
      );
      expect(names).toEqual(['demo']);
    });

    test('reports uncommitted changes together with the remote fields', () => {
      git(demo, 'remote', 'add', 'origin', 'https://example.test/demo.git');
      writeFileSync(path.join(demo, 'new.ts'), 'a\n');
      const [entry] = parse(run(main, ['inspect']).out);
      expect(entry.files).toEqual([
        { path: 'plugins/demo/new.ts', additions: 1, deletions: 0 },
      ]);
      expect(entry.remote_name).toBe('origin');
      expect(entry.remote_url).toBe('https://example.test/demo.git');
    });

    test('task-worktree output is unchanged by the main-checkout remote fields', () => {
      git(demo, 'remote', 'add', 'origin', 'https://example.test/demo.git');
      run(wt, ['materialize']);
      writeFileSync(path.join(wt, 'plugins/demo/index.ts'), 'one\ntwo\n');
      const [entry] = parse(run(wt, ['inspect']).out);
      expect(entry).toMatchObject({
        name: 'demo',
        path: 'plugins/demo',
        base: 'develop',
        branch: 'feat',
      });
      expect(entry).not.toHaveProperty('remote_name');
      expect(entry).not.toHaveProperty('remote_url');
    });
  });
});
