import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { commit, git } from './test-repo.ts';
import { sharedPair, runGarden } from './test-garden.ts';
import { claimAnyType } from './test-weeds.ts';

function sharedBed(
  t: TestContext,
  files: Readonly<Record<string, string>>,
): {
  readonly dir: string;
  readonly tip: string;
  readonly share: (more: Readonly<Record<string, string>>) => string;
} {
  const { first, second, remote } = sharedPair(t);
  git(first, ['switch', '-q', '-c', 'tended']);
  const share = (more: Readonly<Record<string, string>>): string => {
    const shared = commit(first, more);
    git(first, ['push', '-q', '--force', remote, `${shared}:refs/tometo/beds/any-type`]);

    return shared;
  };
  const tip = share(files);
  claimAnyType(second);

  return { dir: second, tip, share };
}

test('bed with a shared bed and no local branch starts from the shared bed commit and merges the base', (t) => {
  const { dir } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  const gained = commit(dir, { 'src/b.ts': 'export const b = 2;\n' });
  const bed = join(dir, '.claude', 'worktrees', 'tometo-any-type');

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    [result.summary.get('start'), readFileSync(join(bed, 'src', 'a.ts'), 'utf8'), existsSync(join(bed, 'src', 'b.ts'))],
    [gained, 'export const a: number = 1;\n', true],
  );
});

test("bed names the range of another clone's commits it took from the shared bed, and none when it took none", (t) => {
  const { dir, tip, share } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  const bed = join(dir, '.claude', 'worktrees', 'tometo-any-type');
  const made = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  const again = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  const before = git(bed, ['rev-parse', 'HEAD']);
  const later = share({ 'src/c.ts': 'export const c = 3;\n' });
  const merged = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;

  assert.deepEqual(
    [made.get('shared'), again.get('shared'), merged.get('shared')],
    [`${String(made.get('start'))}..${tip}`, undefined, `${before}..${later}`],
  );
});

test("bed names another clone's commits from where they part from the local bed's own, so its diff holds only theirs", (t) => {
  const { dir, tip, share } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  assert.equal(runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).status, 0);
  commit(join(dir, '.claude', 'worktrees', 'tometo-any-type'), { 'src/d.ts': 'export const d = 4;\n' });
  const later = share({ 'src/c.ts': 'export const c = 3;\n' });

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.equal(result.summary.get('shared'), `${tip}..${later}`);
});

test('bed with a local bed behind the shared bed fast-forwards it', (t) => {
  const { dir, share } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  assert.equal(runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).status, 0);
  const later = share({ 'src/c.ts': 'export const c = 3;\n' });

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(join(dir, '.claude', 'worktrees', 'tometo-any-type'), ['rev-parse', 'HEAD']), later);
});

test('bed with a local bed and a shared bed that both moved merges the shared bed in', (t) => {
  const { dir, share } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  assert.equal(runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).status, 0);
  const bed = join(dir, '.claude', 'worktrees', 'tometo-any-type');
  const work = commit(bed, { 'src/d.ts': 'export const d = 4;\n' });
  const later = share({ 'src/c.ts': 'export const c = 3;\n' });

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    [work, later].map((commitId) => git(bed, ['merge-base', '--is-ancestor', commitId, 'HEAD'])),
    ['', ''],
  );
});

test('bed whose shared bed conflicts with the local bed exits 2, names the bed, and leaves it as it was', (t) => {
  const { dir, share } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  assert.equal(runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).status, 0);
  const bed = join(dir, '.claude', 'worktrees', 'tometo-any-type');
  const work = commit(bed, { 'src/c.ts': 'export const c = 4;\n' });
  share({ 'src/c.ts': 'export const c = 3;\n' });

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.equal(result.status, 2);
  assert.match(
    result.stderr,
    /^garden: origin's tometo\/any-type does not merge into .*worktrees[\\/]tometo-any-type cleanly/,
  );
  assert.deepEqual(
    [git(bed, ['rev-parse', 'HEAD']), git(bed, ['status', '--porcelain', '--untracked-files=no'])],
    [work, ''],
  );
});

test('bed whose shared bed conflicts with the base and no local branch exits 2 and leaves the branch at the shared bed', (t) => {
  const { dir, tip } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  commit(dir, { 'src/a.ts': 'export const a: string = "1";\n' });

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /^garden: main does not merge into .*worktrees[\\/]tometo-any-type cleanly/);
  assert.deepEqual(
    [
      git(dir, ['rev-parse', 'tometo/any-type']),
      git(join(dir, '.claude', 'worktrees', 'tometo-any-type'), ['status', '--porcelain']),
    ],
    [tip, ''],
  );
});
