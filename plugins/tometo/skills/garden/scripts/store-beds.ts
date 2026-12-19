// The shared beds: which bed branches a sync pushes to origin as the branch tometo/beds/<class>, which stay local and
// why.
import { ownCommits } from './store-bed-commits.ts';
import type { BedGuard } from './garden-host.ts';
import { bedBranch, bedBranchRefs, fetchedBedsNamespace, localNamespace, sharedBedRef } from './garden-names.ts';
import { bedCommit, eventPath, latestTendedClose } from './log.ts';
import { classPattern } from './log-fields.ts';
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

export function fetchedBedRef(weedClass: string): string {
  return `${fetchedBedsNamespace}${weedClass}`;
}

// The tip of origin's bed a sync fetched while origin's host guarded it, and the tip a sync last asked the host about,
// so a sync asks once for each tip.
const guardedBeds = `${localNamespace}guarded/beds/`;
const checkedBeds = `${localNamespace}checked/beds/`;

export function guardedBedRef(weedClass: string): string {
  return `${guardedBeds}${weedClass}`;
}

function checkedBedRef(weedClass: string): string {
  return `${checkedBeds}${weedClass}`;
}

export type BedGuardCheck = (originUrl: string, weedClass: string) => BedGuard;

/**
 * Asks origin's host about each fetched shared bed of a class whose tip it has not answered for yet, and drops the
 * answers for beds origin no longer has. A branch under tometo/beds/ that names no class is never asked about. The
 * answers only save asking again, so a write another sync wins is left to it.
 */
export function checkBedGuards(clone: Clone, tips: BedTips, originUrl: string, guard: BedGuardCheck): void {
  const updates = [...tips].flatMap(([name, oid]) => {
    const answered = [guardedBeds, checkedBeds].find((prefix) => name.startsWith(prefix));

    if (answered !== undefined) {
      return tips.has(fetchedBedRef(name.slice(answered.length))) ? [] : [`delete ${name}\n`];
    }

    const weedClass = name.slice(fetchedBedsNamespace.length);

    if (!name.startsWith(fetchedBedsNamespace) || !classPattern.test(weedClass)) {
      return [];
    }

    if (tips.get(checkedBedRef(weedClass)) === oid) {
      return [];
    }

    const guarded = guardedBedRef(weedClass);

    return [
      `update ${checkedBedRef(weedClass)} ${oid}\n`,
      guard(originUrl, weedClass) === 'guarded' ? `update ${guarded} ${oid}\n` : `delete ${guarded}\n`,
    ];
  });

  if (updates.length > 0) {
    gitSucceeds(clone.path, ['update-ref', '--stdin'], { input: updates.join('') });
  }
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

/** The tips of every bed ref a sync reads, by ref name: bed branches, origin's fetched beds, and this clone's marks on them. */
export type BedTips = ReadonlyMap<string, string>;

export function bedTips(clone: Clone): BedTips {
  // Stryker disable next-line ArrayDeclaration: equivalent, with no prefix git lists every ref, and only the refs under these are read from the list
  return refsUnder(clone.path, [bedBranchRefs, fetchedBedsNamespace, unpushedBeds, guardedBeds, checkedBeds]);
}

export function planBeds(clone: Clone, tips: BedTips, leaving: readonly { readonly path: string }[]): BedPlan {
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
      : `does not descend from origin's bed`;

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
