// The shared beds: which bed branches a sync pushes to origin as refs/tometo/beds/<class>, which stay local and why.
import { ownCommits } from './store-bed-commits.ts';
import { bedBranch, bedBranchRefs, fetchedNamespace, localNamespace, sharedNamespace } from './garden-names.ts';
import { bedCommit, eventPath, latestTendedClose } from './log.ts';
import {
  git,
  gitReason,
  gitSucceeds,
  isKnownAncestor,
  networkGit,
  noLazyFetch,
  objectIds,
  pushReport,
  refsUnder,
  timedOut,
} from './store-git.ts';
import { logRef, machinePathTest, readReplica } from './store-log.ts';
import type { Clone } from './store-log.ts';

const fetchedBeds = `${fetchedNamespace}beds/`;

export function fetchedBedRef(weedClass: string): string {
  return `${fetchedBeds}${weedClass}`;
}

function sharedBedRef(weedClass: string): string {
  return `${sharedNamespace}beds/${weedClass}`;
}

// The taken commits of a bed: where another clone's commits it took, and no human has reviewed, start and end. Kept in
// two local refs that a sync never pushes; a record counts only while both exist.
export type TakenCommits = { readonly from: string; readonly to: string };

function takenCommitRefs(weedClass: string): { readonly fromRef: string; readonly toRef: string } {
  const prefix = `${localNamespace}unreviewed/beds/${weedClass}/`;

  return { fromRef: `${prefix}from`, toRef: `${prefix}to` };
}

export function takenCommits(top: string, weedClass: string): TakenCommits | undefined {
  const { fromRef, toRef } = takenCommitRefs(weedClass);
  const [from, to] = objectIds(top, [fromRef, toRef]);

  return from !== undefined && to !== undefined ? { from, to } : undefined;
}

export function recordTakenCommits(top: string, weedClass: string, taken: TakenCommits): void {
  const { fromRef, toRef } = takenCommitRefs(weedClass);
  git(top, ['update-ref', '--stdin'], { input: `update ${fromRef} ${taken.from}\nupdate ${toRef} ${taken.to}\n` });
}

export function dropTakenCommits(top: string, weedClass: string): void {
  const { fromRef, toRef } = takenCommitRefs(weedClass);
  git(top, ['update-ref', '--stdin'], { input: `delete ${fromRef}\ndelete ${toRef}\n` });
}

/** The shell command a human runs to clear the taken commits, given the checkout's path quoted for the shell. */
export function clearTakenCommand(quotedTop: string, weedClass: string): string {
  const { fromRef, toRef } = takenCommitRefs(weedClass);

  return `git -C ${quotedTop} update-ref -d ${fromRef} && git -C ${quotedTop} update-ref -d ${toRef}`;
}

const unpushedBeds = `${localNamespace}unpushed/beds/`;

function unpushedBedRef(weedClass: string): string {
  return `${unpushedBeds}${weedClass}`;
}

// A hunk's lines are counted from its header, so no line inside it is taken for a header by how its text starts. A
// merge's combined diff (--cc) marks each line once per parent; a line with no - is in the result, and one with a +
// is new to some parent. A commit starts with a NUL and its id, and its message ends at a NUL, which no message holds.
function readBedLog(log: string): { readonly commits: readonly string[]; readonly added: readonly string[] } {
  const commits: string[] = [];
  const added: string[] = [];
  let inMessage = false;
  let parents: number;
  let left = 0;

  log.split('\n').forEach((line) => {
    if (inMessage) {
      const end = line.indexOf('\0');
      // Stryker disable next-line ConditionalExpression,MethodExpression: equivalent, the line is read only for a path on this machine, which matches the same with the closing NUL left on the line
      added.push(end === -1 ? line : line.slice(0, end));
      inMessage = end === -1;

      return;
    }

    // Stryker disable next-line ConditionalExpression: equivalent, a line inside a hunk starts with its marks, so only a line outside one starts with a NUL
    if (left === 0 && line.startsWith('\0')) {
      commits.push(line.slice(1));
      inMessage = true;

      return;
    }

    if (left === 0) {
      const hunk = /^(@@+) (?:-\d+(?:,\d+)? )+\+\d+(?:,(\d+))? \1/.exec(line);

      if (hunk !== null) {
        // One @ per parent and one more: the header's first space follows them.
        parents = line.indexOf(' ') - 1;
        left = Number(hunk[2] ?? '1');
      }

      return;
    }

    const marks = line.slice(0, parents);

    if (!marks.includes('-') && !line.startsWith('\\')) {
      left -= 1;

      if (marks.includes('+')) {
        added.push(line.slice(parents));
      }
    }
  });

  return { commits, added };
}

function bedStaysLocal(clone: Clone, tip: string, shared: string | undefined): string | undefined {
  const { commits, added } = readBedLog(
    git(
      clone.path,
      [
        'log',
        '-p',
        '--cc',
        '--text',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--no-show-signature',
        '--format=%x00%H%n%B%x00',
        tip,
        '--not',
        '--remotes=origin',
        ...(shared === undefined ? [] : [shared]),
      ],
      noLazyFetch,
    ),
  );
  const owned = ownCommits(clone.path, tip);

  if (owned === undefined) {
    return (
      'stays local: a HEAD here is on a branch with no commit yet, and git cannot read the reflog it keeps, so the ' +
      'commits it holds are unknown'
    );
  }

  const own = new Set(owned);

  if (commits.some((commit) => !own.has(commit))) {
    return 'stays local: it would bring origin a commit this repository holds outside the garden';
  }

  return added.some(machinePathTest(clone)) ? 'stays local: it holds a path on this machine' : undefined;
}

function divergedFrom(clone: Clone, weedClass: string, shared: string): string {
  return objectIds(clone.path, [`${shared}^{commit}`])[0] === undefined
    ? `stays local: origin's ${sharedBedRef(weedClass)} is not a commit`
    : `does not descend from origin's bed`;
}

interface Bed {
  readonly weedClass: string;
  readonly tip: string;
}

interface BedPlan {
  readonly pushing: readonly Bed[];
  readonly diverged: readonly string[];
  readonly landed: readonly Bed[];
}

const marked: unique symbol = Symbol('marked');

export interface MarkedBeds {
  readonly [marked]: BedPlan;
}

export function planBeds(clone: Clone, leaving: readonly { readonly path: string }[]): BedPlan {
  // Stryker disable next-line ArrayDeclaration: equivalent, with no prefix git lists every ref, and only the refs under these three are read from the list
  const tips = refsUnder(clone.path, [bedBranchRefs, fetchedBeds, unpushedBeds]);
  const candidates = [...tips].flatMap(([name, oid]) => {
    const weedClass = name.slice(bedBranchRefs.length);

    return name.startsWith(bedBranchRefs) && tips.get(fetchedBedRef(weedClass)) !== oid
      ? [{ weedClass, tip: oid }]
      : [];
  });
  const landed = [...tips].flatMap(([name, oid]) => {
    const weedClass = name.slice(unpushedBeds.length);

    return name.startsWith(unpushedBeds) && tips.get(fetchedBedRef(weedClass)) === oid ? [{ weedClass, tip: oid }] : [];
  });

  if (candidates.length === 0) {
    return { pushing: [], diverged: [], landed };
  }

  const { events } = readReplica(clone.path, logRef);
  const leavingPaths = new Set(leaving.map(({ path }) => path));
  const judged = candidates.flatMap((bed) => {
    const close = latestTendedClose(events, bed.weedClass);
    const shared = tips.get(fetchedBedRef(bed.weedClass));

    if (close === undefined || !bed.tip.startsWith(bedCommit(close.by))) {
      return [];
    }

    if (shared === undefined) {
      return leavingPaths.has(eventPath(close.uuid)) || tips.get(unpushedBedRef(bed.weedClass)) === bed.tip
        ? [{ ...bed, why: bedStaysLocal(clone, bed.tip, shared) }]
        : [];
    }

    const why = isKnownAncestor(clone.path, shared, bed.tip)
      ? bedStaysLocal(clone, bed.tip, shared)
      : divergedFrom(clone, bed.weedClass, shared);

    return [{ ...bed, why }];
  });
  const pushing = judged.flatMap(({ weedClass, tip, why }) => (why === undefined ? [{ weedClass, tip }] : []));
  const diverged = judged.flatMap(({ weedClass, why }) =>
    why === undefined ? [] : [`${weedClass}: ${bedBranch(weedClass)} ${why}`],
  );

  return { pushing, diverged, landed };
}

export function markUnpushed(clone: Clone, plan: BedPlan): MarkedBeds {
  plan.landed.forEach(({ weedClass, tip }) => {
    unmarkIfStillAt(clone, weedClass, tip);
  });

  if (plan.pushing.length > 0) {
    git(clone.path, ['update-ref', '--stdin'], {
      input: plan.pushing.map(({ weedClass, tip }) => `update ${unpushedBedRef(weedClass)} ${tip}\n`).join(''),
    });
  }

  return { [marked]: plan };
}

function unmarkIfStillAt(clone: Clone, weedClass: string, tip: string): void {
  gitSucceeds(clone.path, ['update-ref', '-d', unpushedBedRef(weedClass), tip]);
}

export function pushBeds(
  clone: Clone,
  { [marked]: { pushing, diverged } }: MarkedBeds,
  { pushUrl, timeoutMs }: { readonly pushUrl: string; readonly timeoutMs: number },
): readonly string[] {
  if (pushing.length === 0) {
    return diverged;
  }

  const pushed = networkGit(
    clone,
    [
      'push',
      '--porcelain',
      '--end-of-options',
      pushUrl,
      ...pushing.map(({ weedClass, tip }) => `${tip}:${sharedBedRef(weedClass)}`),
    ],
    timeoutMs,
  );
  // A push that failed before it reached the refs reports none of them.
  const reported = pushReport(pushed.stdout);
  const outcomes = pushing.map(({ weedClass, tip }) => {
    const line = reported.get(sharedBedRef(weedClass));

    if (line === undefined) {
      return { weedClass, tip, why: timedOut(pushed) ? 'timed out' : gitReason(pushed.stderr) };
    }

    return { weedClass, tip, why: line.flag === '!' ? line.summary : undefined };
  });

  outcomes
    .filter(({ why }) => why === undefined)
    .forEach(({ weedClass, tip }) => {
      unmarkIfStillAt(clone, weedClass, tip);
    });

  return [
    ...diverged,
    ...outcomes.flatMap(({ weedClass, why }) => (why === undefined ? [] : [`${weedClass}: ${why}`])),
  ];
}
