// Which of a bed's commits are its own: made in the bed, so that sharing the bed brings origin nothing else.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitSucceeds, noLazyFetch, optionalGit } from './store-git.ts';

const bedBranches = 'refs/heads/tometo/';

const gardenPrefixes = [bedBranches, 'refs/tometo/', 'refs/tometo-local/'];

// The value of a `worktree list --porcelain` entry's line that starts with the key.
function field(lines: readonly string[], key: string): string | undefined {
  return lines.find((line) => line.startsWith(`${key} `))?.slice(key.length + 1);
}

// The HEAD of each worktree that is not a bed and that git would not prune: --all would read the beds' HEADs too,
// and --single-worktree reads none but the one it runs in.
function userHeads(repository: string): readonly string[] {
  const entries = git(repository, ['worktree', 'list', '--porcelain'], noLazyFetch)
    .split('\n\n')
    .map((entry) => entry.split('\n'));

  return entries.flatMap((lines) => {
    const head = field(lines, 'HEAD');
    const bed = field(lines, 'branch')?.startsWith(bedBranches) === true;
    const prunable = lines.some((line) => line.startsWith('prunable'));

    return head === undefined || bed || prunable ? [] : [head];
  });
}

// The HEAD reflog of each linked worktree that is not a bed, by the name the repository reads it under. The
// repository keeps it, so it is there when the worktree's folder is gone.
function worktreeReflogs(repository: string): readonly string[] {
  const commonDir = git(repository, ['rev-parse', '--path-format=absolute', '--git-common-dir'], noLazyFetch);
  const admin = join(commonDir, 'worktrees');
  const ids = existsSync(admin) ? readdirSync(admin) : [];

  return ids
    .map((id) => `worktrees/${id}/HEAD`)
    .filter(
      (head) =>
        optionalGit(repository, ['symbolic-ref', '-q', head], noLazyFetch)?.startsWith(bedBranches) !== true &&
        gitSucceeds(repository, ['reflog', 'exists', head], noLazyFetch),
    );
}

// Every commit a reflog outside the garden's namespaces names: the repository's own and each user worktree's HEAD's.
// --reflog would read the beds' reflogs too.
function reflogCommits(repository: string): readonly string[] {
  const own = git(repository, ['reflog', 'list'], noLazyFetch)
    .split('\n')
    .filter((ref) => ref !== '' && !gardenPrefixes.some((prefix) => ref.startsWith(prefix)));
  const reflogs = [...own, ...worktreeReflogs(repository)];

  if (reflogs.length === 0) {
    return [];
  }

  // On stdin, as many reflogs would pass Windows' limit on a command line's length.
  return git(repository, ['log', '-g', '--format=%H', '--stdin', '--'], {
    ...noLazyFetch,
    input: reflogs.map((ref) => `${ref}\n`).join(''),
  })
    .split('\n')
    .filter((line) => line !== '');
}

// The commits from tip that no ref outside the garden's namespaces reaches, newest first.
export function ownCommits(repository: string, tip: string): readonly string[] {
  const excluded = gardenPrefixes.map((prefix) => `--exclude=${prefix}*`);
  // On stdin, as a long reflog would pass Windows' limit on a command line's length.
  const holders = [...userHeads(repository), ...reflogCommits(repository)].map((oid) => `^${oid}\n`).join('');
  const args = ['rev-list', '--stdin', tip, '--not', '--single-worktree', ...excluded, '--all'];

  return git(repository, args, { ...noLazyFetch, input: holders })
    .split('\n')
    .filter((line) => line !== '');
}
