import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { commit, fixtureGit } from './test-repo.ts';
import { sharedPair, runGarden } from './test-garden.ts';
import { claimAnyType } from './test-weeds.ts';
import { guardedBedRef } from './store-beds.ts';

function sharedBed(
  t: TestContext,
  files: Readonly<Record<string, string>>,
): {
  readonly dir: string;
  readonly tip: string;
  readonly share: (more: Readonly<Record<string, string>>) => string;
  readonly unshare: () => void;
  readonly rewrite: (more: Readonly<Record<string, string>>) => string;
} {
  const { first, second, remote } = sharedPair(t);
  fixtureGit(first, ['switch', '-q', '-c', 'tended']);
  const share = (more: Readonly<Record<string, string>>): string => {
    const shared = commit(first, more);
    fixtureGit(first, ['push', '-q', '--force', remote, `${shared}:refs/heads/tometo/beds/any-type`]);

    return shared;
  };
  const unshare = (): void => {
    fixtureGit(first, ['push', '-q', remote, ':refs/heads/tometo/beds/any-type']);
  };
  const rewrite = (more: Readonly<Record<string, string>>): string => {
    fixtureGit(first, ['switch', '-q', '-c', 'rewritten', 'main']);

    return share(more);
  };
  const tip = share(files);
  claimAnyType(second);

  return { dir: second, tip, share, unshare, rewrite };
}

function clearTaken(dir: string): void {
  for (const end of ['from', 'to']) {
    fixtureGit(dir, ['update-ref', '-d', `refs/tometo-local/unreviewed/beds/any-type/${end}`]);
  }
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

test("bed takes the shared bed's tip the last sync found guarded by origin's host as trusted, recording nothing", (t) => {
  const { dir, tip } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  fixtureGit(dir, ['update-ref', guardedBedRef('any-type'), tip]);

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.deepEqual(
    [result.status, result.summary.get('taken'), result.summary.get('trusted')],
    [0, undefined, true],
    result.stderr,
  );
  assert.equal(fixtureGit(dir, ['for-each-ref', 'refs/tometo-local/unreviewed/']), '');
});

test("bed extends the commits it took no human cleared to a later tip origin's host guards, and stays untrusted", (t) => {
  const { dir, share } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  const made = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  const later = share({ 'src/c.ts': 'export const c = 3;\n' });
  assert.equal(runGarden(dir, ['sync']).status, 0);
  fixtureGit(dir, ['update-ref', guardedBedRef('any-type'), later]);

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.deepEqual(
    [result.status, result.summary.get('taken'), result.summary.get('trusted')],
    [0, `${String(made.get('taken')).replace(/\.\..*$/, '')}..${later}`, undefined],
  );
});

test("bed names another clone's commits on every run until a human clears them, then only the ones after", (t) => {
  const { dir, tip, share } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  const bed = join(dir, '.claude', 'worktrees', 'tometo-any-type');
  const made = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  const again = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  clearTaken(dir);
  const reviewed = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  const before = fixtureGit(bed, ['rev-parse', 'HEAD']);
  const later = share({ 'src/c.ts': 'export const c = 3;\n' });
  const merged = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  const first = `${String(made.get('start'))}..${tip}`;

  assert.deepEqual(
    [made.get('taken'), again.get('taken'), reviewed.get('taken'), merged.get('taken')],
    [first, first, undefined, `${before}..${later}`],
  );
});

test("bed run a third time still names another clone's commits it took, as the second run did", (t) => {
  const { dir } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  const bed = (): unknown => runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary.get('taken');
  const made = bed();
  const again = bed();
  const third = bed();

  assert.deepEqual([again, third], [made, made]);
  assert.notEqual(made, undefined);
});

test("bed names another clone's later commits from where they part from the local bed's own, so their diff holds only theirs", (t) => {
  const { dir, tip, share } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  assert.equal(runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).status, 0);
  clearTaken(dir);
  commit(join(dir, '.claude', 'worktrees', 'tometo-any-type'), { 'src/d.ts': 'export const d = 4;\n' });
  const later = share({ 'src/c.ts': 'export const c = 3;\n' });

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.equal(result.summary.get('taken'), `${tip}..${later}`);
});

test("bed run again after a base conflict it left for a hand merge still names the other clone's commits", (t) => {
  const { dir, tip } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  const parted = fixtureGit(dir, ['rev-parse', 'HEAD']);
  commit(dir, { 'src/a.ts': 'export const a: string = "1";\n' });
  assert.equal(runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).status, 2);
  fixtureGit(join(dir, '.claude', 'worktrees', 'tometo-any-type'), [
    'merge',
    '-q',
    '-X',
    'ours',
    '-m',
    'merge main',
    'main',
  ]);

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.deepEqual([result.status, result.summary.get('taken')], [0, `${parted}..${tip}`]);
});

test("bed still names another clone's commits it took after that clone deletes its shared bed", (t) => {
  const { dir, unshare } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  const made = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  unshare();

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.deepEqual([result.status, result.summary.get('taken')], [0, made.get('taken')]);
});

test('bed whose shared bed was rewritten after it took commits no human reviewed exits 2 and merges nothing', (t) => {
  const { dir, rewrite } = sharedBed(t, { 'package.json': '{ "scripts": { "postinstall": "node x.js" } }\n' });
  const made = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  const bed = join(dir, '.claude', 'worktrees', 'tometo-any-type');
  const before = fixtureGit(bed, ['rev-parse', 'HEAD']);
  rewrite({ 'src/y.ts': 'export const y = 1;\n' });

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.equal(result.status, 2);
  assert.match(
    result.stderr,
    new RegExp(
      `no longer holds the commits bed took, ${String(made.get('taken'))}, which no .* clears it with: git -C `,
    ),
  );
  assert.equal(fixtureGit(bed, ['rev-parse', 'HEAD']), before);
});

test("bed names none of this clone's own commits after it shares its bed back to origin", (t) => {
  const { dir } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  const made = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  const own = commit(join(dir, '.claude', 'worktrees', 'tometo-any-type'), { 'src/own.ts': 'export const own = 1;\n' });
  fixtureGit(dir, ['push', '-q', '--force', 'origin', `${own}:refs/heads/tometo/beds/any-type`]);

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.deepEqual([result.status, result.summary.get('taken')], [0, made.get('taken')]);
});

test('bed of a new bed after the shared bed landed names nothing, whatever an old bed recorded', (t) => {
  const { dir, tip } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  assert.equal(runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).status, 0);
  fixtureGit(dir, ['worktree', 'remove', '--force', join(dir, '.claude', 'worktrees', 'tometo-any-type')]);
  fixtureGit(dir, ['branch', '-q', '-D', 'tometo/tend/any-type']);
  fixtureGit(dir, ['merge', '-q', '--no-edit', tip]);

  const made = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  const again = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;

  assert.deepEqual([made.get('taken'), again.get('taken')], [undefined, undefined]);
});

test('bed prints with the taken commits the command that clears them, its checkout quoted as for the way back', (t) => {
  const { dir } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });

  const { summary } = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  const checkout = String(summary.get('back')).slice('cd '.length);
  const refs = 'refs/tometo-local/unreviewed/beds/any-type';
  assert.equal(
    summary.get('clear'),
    `git -C ${checkout} update-ref -d ${refs}/from && git -C ${checkout} update-ref -d ${refs}/to`,
  );
});

test("bed extends the taken commits to another clone's later ones while no human has cleared the first", (t) => {
  const { dir, share } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  const made = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).summary;
  const later = share({ 'src/c.ts': 'export const c = 3;\n' });

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.equal(result.summary.get('taken'), `${String(made.get('taken')).replace(/\.\..*$/, '')}..${later}`);
});

test("bed refused over a merge in progress records none of another clone's later commits", (t) => {
  const { dir, share } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  assert.equal(runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).status, 0);
  clearTaken(dir);
  commit(dir, { 'src/z.ts': 'export const z = 1;\n' });
  fixtureGit(join(dir, '.claude', 'worktrees', 'tometo-any-type'), ['merge', '-q', '--no-commit', '--no-ff', 'main']);
  share({ 'src/c.ts': 'export const c = 3;\n' });

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.deepEqual([result.status, fixtureGit(dir, ['for-each-ref', 'refs/tometo-local/unreviewed/'])], [2, '']);
});

test('bed with a local bed behind the shared bed fast-forwards it', (t) => {
  const { dir, share } = sharedBed(t, { 'src/a.ts': 'export const a: number = 1;\n' });
  assert.equal(runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']).status, 0);
  const later = share({ 'src/c.ts': 'export const c = 3;\n' });

  const result = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fixtureGit(join(dir, '.claude', 'worktrees', 'tometo-any-type'), ['rev-parse', 'HEAD']), later);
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
    [work, later].map((commitId) => fixtureGit(bed, ['merge-base', '--is-ancestor', commitId, 'HEAD'])),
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
    /^garden: origin's tometo\/beds\/any-type does not merge into .*worktrees[\\/]tometo-any-type cleanly/,
  );
  assert.deepEqual(
    [fixtureGit(bed, ['rev-parse', 'HEAD']), fixtureGit(bed, ['status', '--porcelain', '--untracked-files=no'])],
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
      fixtureGit(dir, ['rev-parse', 'tometo/tend/any-type']),
      fixtureGit(join(dir, '.claude', 'worktrees', 'tometo-any-type'), ['status', '--porcelain']),
    ],
    [tip, ''],
  );
});
