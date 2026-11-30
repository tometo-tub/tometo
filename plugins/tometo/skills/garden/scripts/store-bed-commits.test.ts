import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { ownCommits } from './store-bed-commits.ts';
import { commit, git, repo } from './test-repo.ts';

interface Bed {
  readonly dir: string;
  readonly bed: string;
  readonly tip: string;
}

// A repository whose bed of class x, a worktree on tometo/x, holds one commit of its own on top of main.
function bedRepo(t: TestContext): Bed {
  const dir = repo(t);
  commit(dir, { 'a.txt': 'a\n' });
  const bed = join(dir, '.claude', 'worktrees', 'tometo-x');
  git(dir, ['worktree', 'add', '-q', '-b', 'tometo/x', bed, 'main']);
  const tip = commit(bed, { 'b.txt': 'b\n' });

  return { dir, bed, tip };
}

test("a bed's commit that only the bed holds is its own", (t) => {
  const { dir, tip } = bedRepo(t);

  assert.deepEqual(ownCommits(dir, tip), [tip]);
});

test("a commit a user's worktree has checked out, detached, is not the bed's own", (t) => {
  const { dir, tip } = bedRepo(t);
  git(dir, ['worktree', 'add', '-q', '--detach', join(dir, '..', 'other'), tip]);

  assert.deepEqual(ownCommits(dir, tip), []);
});

test("a branch, tag, remote ref or stash holding a commit takes it from the bed; the garden's own refs do not", (t) => {
  const holders = [
    'refs/heads/copy',
    'refs/tags/t',
    'refs/remotes/other/b',
    'refs/stash',
    'refs/tometo/beds/x',
    'refs/tometo-local/unpushed/beds/x',
    'refs/heads/tometo/y',
  ];

  assert.deepEqual(
    holders.map((holder) => {
      const { dir, tip } = bedRepo(t);
      git(dir, ['update-ref', holder, tip]);

      return ownCommits(dir, tip).length;
    }),
    [0, 0, 0, 0, 1, 1, 1],
  );
});

test("a commit only a reflog outside the garden still holds is not the bed's own", (t) => {
  const { dir, tip } = bedRepo(t);
  git(dir, ['checkout', '-q', '--detach', tip]);
  git(dir, ['checkout', '-q', 'main']);

  assert.deepEqual(ownCommits(dir, tip), []);
});

test("a user's worktree whose folder was deleted without git is passed over, not an error", (t) => {
  const { dir, tip } = bedRepo(t);
  const other = join(dir, '..', 'other');
  git(dir, ['worktree', 'add', '-q', '--detach', other, 'main']);
  rmSync(other, { recursive: true, force: true });

  assert.deepEqual(ownCommits(dir, tip), [tip]);
});

test("a commit only the HEAD reflog of a user's other worktree still holds is not the bed's own", (t) => {
  const { dir, tip } = bedRepo(t);
  const other = join(dir, '..', 'other');
  git(dir, ['worktree', 'add', '-q', '--detach', other, tip]);
  git(other, ['checkout', '-q', '--detach', 'main']);

  assert.deepEqual(ownCommits(dir, tip), []);
});
