// Which of a bed's commits are its own: made in the bed, so that sharing the bed brings origin nothing else.
import { git } from './store-git.ts';

const gardenPrefixes = ['refs/heads/tometo/', 'refs/tometo/', 'refs/tometo-local/'];

interface Worktree {
  readonly path: string;
  readonly head: string;
}

// The value of a `worktree list --porcelain` entry's line that starts with the key.
function field(lines: readonly string[], key: string): string | undefined {
  return lines.find((line) => line.startsWith(`${key} `))?.slice(key.length + 1);
}

// Each worktree that is not a bed and whose folder is there: --all would read the beds' HEADs too, and
// --single-worktree reads none but the one it runs in.
function userWorktrees(repository: string): readonly Worktree[] {
  const entries = git(repository, ['worktree', 'list', '--porcelain'], { readsOnly: true })
    .split('\n\n')
    .map((entry) => entry.split('\n'));

  return entries.flatMap((lines) => {
    const path = field(lines, 'worktree');
    const head = field(lines, 'HEAD');
    const bed = field(lines, 'branch')?.startsWith('refs/heads/tometo/') === true;
    const prunable = lines.some((line) => line.startsWith('prunable'));

    return path === undefined || head === undefined || bed || prunable ? [] : [{ path, head }];
  });
}

// Every commit a reflog outside the garden's namespaces names, as the worktree sees them: its own HEAD's and the
// shared refs'. --reflog would read the beds' reflogs too.
function reflogCommits(worktree: string): readonly string[] {
  const reflogs = git(worktree, ['reflog', 'list'], { readsOnly: true })
    .split('\n')
    .filter((ref) => ref !== '' && !gardenPrefixes.some((prefix) => ref.startsWith(prefix)));

  return git(worktree, ['log', '-g', '--format=%H', ...reflogs, '--'], { readsOnly: true })
    .split('\n')
    .filter((line) => line !== '');
}

// The commits from tip that no ref outside the garden's namespaces reaches, newest first.
export function ownCommits(repository: string, tip: string): readonly string[] {
  const excluded = gardenPrefixes.map((prefix) => `--exclude=${prefix}*`);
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
