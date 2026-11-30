// Which of a bed's commits are its own: made in the bed, so that sharing the bed brings origin nothing else.
import { git } from './store-git.ts';

const gardenRefs = ['refs/heads/tometo/*', 'refs/tometo/*', 'refs/tometo-local/*'];

interface Worktree {
  readonly path: string;
  readonly head: string;
}

// Each worktree that is not a bed and whose folder is there: --all would read the beds' HEADs too, and
// --single-worktree reads none but the one it runs in.
function userWorktrees(repository: string): readonly Worktree[] {
  const entries = git(repository, ['worktree', 'list', '--porcelain'], { readsOnly: true }).split('\n\n');

  return entries
    .filter((entry) => !entry.includes('\nbranch refs/heads/tometo/') && !/^prunable/m.test(entry))
    .flatMap((entry) => {
      const path = /^worktree (.+)$/m.exec(entry)?.[1];
      const head = /^HEAD ([0-9a-f]+)$/m.exec(entry)?.[1];

      return path === undefined || head === undefined ? [] : [{ path, head }];
    });
}

// Every commit a reflog outside the garden's namespaces names, as the worktree sees them: its own HEAD's and the
// shared refs'. --reflog would read the beds' reflogs too.
function reflogCommits(worktree: string): readonly string[] {
  const reflogs = git(worktree, ['reflog', 'list'], { readsOnly: true })
    .split('\n')
    .filter((ref) => ref !== '' && !gardenRefs.some((pattern) => ref.startsWith(pattern.slice(0, -1))));

  return reflogs.length === 0
    ? []
    : git(worktree, ['log', '-g', '--format=%H', ...reflogs, '--'], { readsOnly: true })
        .split('\n')
        .filter((line) => line !== '');
}

// The commits from tip that no ref outside the garden's namespaces reaches, newest first.
export function ownCommits(repository: string, tip: string): readonly string[] {
  const excluded = gardenRefs.map((pattern) => `--exclude=${pattern}`);
  // On stdin, as a long reflog would pass Windows' limit on a command line's length.
  const holders = userWorktrees(repository)
    .flatMap(({ path, head }) => [head, ...reflogCommits(path)])
    .map((oid) => `^${oid}\n`)
    .join('');
  const args = ['rev-list', '--stdin', tip, '--not', '--single-worktree', ...excluded, '--all'];

  return git(repository, args, { input: holders, readsOnly: true })
    .split('\n')
    .filter((line) => line !== '');
}
