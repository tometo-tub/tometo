// The garden's names in the repository: the refs it shares and the refs it keeps local, its bed branches and the
// folder of its beds. Every other module derives its names from these.

/** The refs a sync shares with origin: the log, the census and the shared beds. */
export const sharedNamespace = 'refs/tometo/';

/** The refs that stay in this clone. */
export const localNamespace = 'refs/tometo-local/';

/** Where a sync fetches origin's shared refs to, under their names in the shared namespace. */
export const fetchedNamespace = `${localNamespace}shared/`;

const bedBranchPrefix = 'tometo/';

/** The refs of every bed branch. */
export const bedBranchRefs = `refs/heads/${bedBranchPrefix}`;

/** The branch of a class's bed. */
export function bedBranch(bedClass: string): string {
  return `${bedBranchPrefix}${bedClass}`;
}

/** The folder of the beds, where Claude Code keeps its own worktrees, relative to the main checkout. */
export const bedsFolder = '.claude/worktrees';

/** The folder of a class's bed, relative to the main checkout, with / between its parts. */
export function bedFolder(bedClass: string): string {
  return `${bedsFolder}/tometo-${bedClass}`;
}
