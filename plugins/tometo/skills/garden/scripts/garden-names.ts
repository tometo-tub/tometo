// The garden's names in the repository: the refs it shares and the refs it keeps local, its bed branches and the
// folder of its beds. Every other module derives its names from these.

/** The refs a sync shares with origin besides the shared beds: the log and the census. */
export const sharedNamespace = 'refs/tometo/';

/** The refs that stay in this clone. */
export const localNamespace = 'refs/tometo-local/';

/** Where a sync fetches origin's log and census to, under their names in the shared namespace. */
export const fetchedNamespace = `${localNamespace}shared/`;

const sharedBedPrefix = 'tometo/beds/';

/** The shared beds on origin: branches, so a host's branch rules can say who updates them. */
export const sharedBedRefs = `refs/heads/${sharedBedPrefix}`;

/** The branch on origin that shares a class's bed. */
export function sharedBed(bedClass: string): string {
  return `${sharedBedPrefix}${bedClass}`;
}

/** The ref on origin that shares a class's bed. */
export function sharedBedRef(bedClass: string): string {
  return `${sharedBedRefs}${bedClass}`;
}

/** Where a sync fetches origin's shared beds to, apart from the log and census so the log's refspec never prunes them. */
export const fetchedBedsNamespace = `${localNamespace}shared-beds/`;

const bedBranchPrefix = 'tometo/tend/';

/** The refs of every bed branch. */
export const bedBranchRefs = `refs/heads/${bedBranchPrefix}`;

/** The branch of a class's bed. */
export function bedBranch(bedClass: string): string {
  return `${bedBranchPrefix}${bedClass}`;
}

/**
 * How a tended close names its bed in the log: `tometo/<class>@<commit>`, the form events have always carried. A
 * label, not a ref: the bed is the branch `tometo/tend/<class>`, and on origin `tometo/beds/<class>`.
 */
export function bedBy(bedClass: string, commit: string): string {
  return `tometo/${bedClass}@${commit}`;
}

/** The folder of the beds, where Claude Code keeps its own worktrees, relative to the main checkout. */
export const bedsFolder = '.claude/worktrees';

/** The folder of a class's bed, relative to the main checkout, with / between its parts. */
export function bedFolder(bedClass: string): string {
  return `${bedsFolder}/tometo-${bedClass}`;
}
