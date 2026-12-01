// Which of a bed's commits are its own: made in the bed, so that sharing the bed brings origin nothing else.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitSucceeds, noLazyFetch, optionalGit } from './store-git.ts';

const bedBranches = 'refs/heads/tometo/';

const gardenPrefixes = [bedBranches, 'refs/tometo/', 'refs/tometo-local/'];

// The HEAD of each linked worktree that is not a bed, by the name the repository reads it under: the repository
// keeps a worktree's HEAD and its reflog, so both are there when the worktree's folder is gone. Undefined when the
// checkout's HEAD or a user worktree's is on a branch with no commit yet but keeps a reflog, which git refuses to read,
// so the commits it holds are unknown. A record whose HEAD file is gone names no branch and is passed over, its reflog
// with it.
function userWorktreeHeads(repository: string): readonly string[] | undefined {
  const commonDir = git(repository, ['rev-parse', '--path-format=absolute', '--git-common-dir'], noLazyFetch);
  const admin = join(commonDir, 'worktrees');
  const heads: string[] = [];

  if (unbornWithReflog(repository, 'HEAD')) {
    return undefined;
  }

  for (const id of existsSync(admin) ? readdirSync(admin) : []) {
    const head = `worktrees/${id}/HEAD`;
    const branch = optionalGit(repository, ['symbolic-ref', '-q', head], noLazyFetch);

    if (branch?.startsWith(bedBranches) === true) {
      continue;
    }

    if (branch !== undefined && unbornWithReflog(repository, head)) {
      return undefined;
    }

    heads.push(head);
  }

  return heads;
}

function unbornWithReflog(repository: string, head: string): boolean {
  return (
    optionalGit(repository, ['rev-parse', '-q', '--verify', head], noLazyFetch) === undefined &&
    gitSucceeds(repository, ['reflog', 'exists', head], noLazyFetch)
  );
}

// Every commit a reflog outside the garden's namespaces names: the repository's own and each user worktree's HEAD's.
// --reflog would read the beds' reflogs too; --ignore-missing passes over a HEAD that keeps no reflog.
function reflogCommits(repository: string, worktreeHeads: readonly string[]): readonly string[] {
  const own = git(repository, ['reflog', 'list'], noLazyFetch)
    .split('\n')
    .filter((ref) => ref !== '' && !gardenPrefixes.some((prefix) => ref.startsWith(prefix)));
  const reflogs = [...own, ...worktreeHeads];

  if (reflogs.length === 0) {
    return [];
  }

  // On stdin, as many reflogs would pass Windows' limit on a command line's length.
  return git(repository, ['log', '-g', '--ignore-missing', '--format=%H', '--stdin', '--'], {
    ...noLazyFetch,
    input: reflogs.map((ref) => `${ref}\n`).join(''),
  })
    .split('\n')
    .filter((line) => line !== '');
}

// The commits from tip that no ref outside the garden's namespaces reaches, newest first. Every worktree that is not
// a bed holds commits, by its HEAD and its HEAD's reflog alike. Undefined when a HEAD on a branch with no commit yet
// keeps a reflog git refuses to read, as the commits it holds are then unknown.
export function ownCommits(repository: string, tip: string): readonly string[] | undefined {
  const excluded = gardenPrefixes.map((prefix) => `--exclude=${prefix}*`);
  const worktreeHeads = userWorktreeHeads(repository);

  if (worktreeHeads === undefined) {
    return undefined;
  }
  // On stdin, as a long reflog would pass Windows' limit on a command line's length.
  const holders = [...worktreeHeads, ...reflogCommits(repository, worktreeHeads)]
    .map((holder) => `^${holder}\n`)
    .join('');
  const args = ['rev-list', '--ignore-missing', '--stdin', tip, '--not', '--single-worktree', ...excluded, '--all'];

  return git(repository, args, { ...noLazyFetch, input: holders })
    .split('\n')
    .filter((line) => line !== '');
}
