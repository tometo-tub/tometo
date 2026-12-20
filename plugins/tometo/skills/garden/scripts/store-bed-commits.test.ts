import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { ownCommits } from './store-bed-commits.ts';
import { commit, fixtureGit, repo, startedGits } from './test-repo.ts';

interface Bed {
  readonly dir: string;
  readonly bed: string;
  readonly tip: string;
}

// A repository whose bed of class x, a worktree on tometo/tend/x, holds one commit of its own on top of main.
function bedRepo(t: TestContext): Bed {
  const dir = repo(t);
  commit(dir, { 'a.txt': 'a\n' });
  const bed = join(dir, '.claude', 'worktrees', 'tometo-x');
  fixtureGit(dir, ['worktree', 'add', '-q', '-b', 'tometo/tend/x', bed, 'main']);
  const tip = commit(bed, { 'b.txt': 'b\n' });

  return { dir, bed, tip };
}

test("a bed's commit that only the bed holds is its own", (t) => {
  const { dir, tip } = bedRepo(t);

  assert.deepEqual(ownCommits(dir, tip), [tip]);
});

test("a commit a user's worktree has checked out, detached, is not the bed's own", (t) => {
  const { dir, tip } = bedRepo(t);
  fixtureGit(dir, ['worktree', 'add', '-q', '--detach', join(dir, '..', 'other'), tip]);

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
    'refs/heads/tometo/tend/y',
  ];

  assert.deepEqual(
    holders.map((holder) => {
      const { dir, tip } = bedRepo(t);
      fixtureGit(dir, ['update-ref', holder, tip]);

      return ownCommits(dir, tip)?.length;
    }),
    [0, 0, 0, 0, 1, 1, 1],
  );
});

test("a commit only a reflog outside the garden still holds is not the bed's own", (t) => {
  const { dir, tip } = bedRepo(t);
  fixtureGit(dir, ['checkout', '-q', '--detach', tip]);
  fixtureGit(dir, ['checkout', '-q', 'main']);

  assert.deepEqual(ownCommits(dir, tip), []);
});

test("a commit only a branch's reflog holds, apart from HEAD's, is not the bed's own; tometo-named branches count", (t) => {
  const { dir, tip } = bedRepo(t);
  fixtureGit(dir, ['update-ref', 'refs/heads/tometo-copy', tip]);
  fixtureGit(dir, ['update-ref', 'refs/heads/tometo-copy', 'main']);

  assert.deepEqual(ownCommits(dir, tip), []);
});

test("a checkout whose reflogs were emptied takes nothing from the bed's own commits", (t) => {
  const { dir, tip } = bedRepo(t);
  fixtureGit(dir, ['reflog', 'expire', '--expire=all', 'HEAD', 'refs/heads/main']);

  assert.deepEqual(ownCommits(dir, tip), [tip]);
});

test("a checkout that keeps no reflog takes nothing from the bed's own commits", (t) => {
  const { dir, tip } = bedRepo(t);
  rmSync(join(dir, '.git', 'logs'), { recursive: true, force: true });

  assert.deepEqual(ownCommitsAndOddLines(t, dir, tip), [[tip], []]);
});

const handedName = /^\^?(?:HEAD|refs\/\S+|worktrees\/[^\s/]+\/HEAD|[0-9a-f]{40})$/;

// The bed's own commits, and each line ownCommits handed a git on stdin that is not one reflog, ref or commit name.
function ownCommitsAndOddLines(
  t: TestContext,
  dir: string,
  tip: string,
): readonly [readonly string[] | undefined, readonly string[]] {
  const started = startedGits(t);
  const own = ownCommits(dir, tip);

  return [
    own,
    started()
      .flatMap(({ input }) => (input === undefined ? [] : input.split('\n').slice(0, -1)))
      .filter((line) => !handedName.test(line)),
  ];
}

test("a bed's own commits are told from one reflog or holder name a line, never an empty or made-up one", (t) => {
  const { dir, tip } = bedRepo(t);
  fixtureGit(dir, ['worktree', 'add', '-q', '--detach', join(dir, '..', 'other'), 'main']);
  fixtureGit(dir, ['reflog', 'expire', '--expire=all', '--all']);

  assert.deepEqual(ownCommitsAndOddLines(t, dir, tip), [[tip], []]);
});

test('a repository with no linked worktree tells the bed its own commits from its reflogs and refs alone', (t) => {
  const dir = repo(t);
  commit(dir, { 'a.txt': 'a\n' });
  fixtureGit(dir, ['checkout', '-q', '-b', 'tometo/tend/x']);
  const tip = commit(dir, { 'b.txt': 'b\n' });
  fixtureGit(dir, ['checkout', '-q', 'main']);
  fixtureGit(dir, ['reflog', 'expire', '--expire=all', '--all']);

  assert.deepEqual(ownCommitsAndOddLines(t, dir, tip), [[tip], []]);
});

test("telling a bed's own commits starts only gits that read", (t) => {
  const { dir, tip } = bedRepo(t);
  const started = startedGits(t);

  ownCommits(dir, tip);

  assert.deepEqual(
    started().filter(({ args }) => args.some((arg) => arg.startsWith('core.hooksPath='))),
    [],
  );
});

test("a commit a user's worktree in a folder whose name holds spaces has checked out is not the bed's own", (t) => {
  const { dir, tip } = bedRepo(t);
  fixtureGit(dir, ['worktree', 'add', '-q', '--detach', join(dir, '..', 'other  dir'), tip]);

  assert.deepEqual(ownCommits(dir, tip), []);
});

test("a user's worktree whose folder was deleted without git is passed over, not an error", (t) => {
  const { dir, tip } = bedRepo(t);
  const other = join(dir, '..', 'other');
  fixtureGit(dir, ['worktree', 'add', '-q', '--detach', other, 'main']);
  rmSync(other, { recursive: true, force: true });

  assert.deepEqual(ownCommits(dir, tip), [tip]);
});

test("a commit a locked user's worktree whose folder is gone has checked out is not the bed's own", (t) => {
  const { dir, tip } = bedRepo(t);
  const other = join(dir, '..', 'on-a-usb-stick');
  fixtureGit(dir, ['worktree', 'add', '-q', '--detach', other, tip]);
  fixtureGit(dir, ['worktree', 'lock', other]);
  rmSync(other, { recursive: true, force: true });

  assert.deepEqual(ownCommits(dir, tip), []);
});

test("a commit only the HEAD reflog of a locked user's worktree whose folder is gone holds is not the bed's own", (t) => {
  const { dir, tip } = bedRepo(t);
  const other = join(dir, '..', 'on-a-usb-stick');
  fixtureGit(dir, ['worktree', 'add', '-q', '--detach', other, tip]);
  fixtureGit(other, ['checkout', '-q', '--detach', 'main']);
  fixtureGit(dir, ['worktree', 'lock', other]);
  rmSync(other, { recursive: true, force: true });

  assert.deepEqual(ownCommits(dir, tip), []);
});

test("a worktree record without a HEAD is passed over, and the bed's HEAD still holds none of its own commits", (t) => {
  const { dir, tip } = bedRepo(t);
  fixtureGit(dir, ['worktree', 'add', '-q', '--detach', join(dir, '..', 'broken'), 'main']);
  rmSync(join(dir, '.git', 'worktrees', 'broken', 'HEAD'));

  assert.deepEqual(ownCommits(dir, tip), [tip]);
});

test("a user's worktree on an unborn branch, whose HEAD reflog git cannot read, leaves the bed's own commits unknown", (t) => {
  const { dir, tip } = bedRepo(t);
  const other = join(dir, '..', 'other');
  fixtureGit(dir, ['worktree', 'add', '-q', '--detach', other, tip]);
  fixtureGit(other, ['checkout', '-q', '--orphan', 'fresh']);

  assert.equal(ownCommits(dir, tip), undefined);
});

test("a checkout on an unborn branch, whose HEAD reflog git cannot read, leaves the bed's own commits unknown", (t) => {
  const { dir, tip } = bedRepo(t);
  fixtureGit(dir, ['checkout', '-q', '--detach', tip]);
  fixtureGit(dir, ['checkout', '-q', '--orphan', 'fresh']);

  assert.equal(ownCommits(dir, tip), undefined);
});

test("a user's worktree on a branch of its own with no commit yet takes nothing from the bed's own commits", (t) => {
  const { dir, tip } = bedRepo(t);
  fixtureGit(dir, ['worktree', 'add', '-q', '--orphan', '-b', 'fresh', join(dir, '..', 'other')]);

  assert.deepEqual(ownCommits(dir, tip), [tip]);
});

test('a checkout with more reflogs than a command line holds still tells the bed its own commits', (t) => {
  const { dir, tip } = bedRepo(t);
  const refs = Array.from({ length: 400 }, (_, index) => `refs/remotes/other/${'b'.repeat(80)}-${String(index)}`);
  const input = refs.map((ref) => `create ${ref} main\n`).join('');
  assert.equal(spawnSync('git', ['update-ref', '--stdin'], { cwd: dir, input }).status, 0);

  assert.deepEqual(ownCommits(dir, tip), [tip]);
});

test("a commit only the HEAD reflog of a user's other worktree still holds is not the bed's own", (t) => {
  const { dir, tip } = bedRepo(t);
  const other = join(dir, '..', 'other');
  fixtureGit(dir, ['worktree', 'add', '-q', '--detach', other, tip]);
  fixtureGit(other, ['checkout', '-q', '--detach', 'main']);

  assert.deepEqual(ownCommits(dir, tip), []);
});
