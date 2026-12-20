// A bed: the repository's worktree on tometo/tend/<class> at .claude/worktrees/tometo-<class>, made from the base and origin's bed of the class, and its
// dependencies, linked to the checkout's node_modules or left with the command that installs them.
import { existsSync, lstatSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitReason, gitSucceeds, isKnownAncestor, objectIds, optionalGit, runGit } from './store-git.ts';
import {
  clearTakenCommand,
  dropTakenCommits,
  fetchedBedRef,
  guardedBedRef,
  recordTakenCommits,
  takenCommits,
} from './store-beds.ts';
import type { TakenCommits } from './store-beds.ts';
import { bedBranch, bedFolder, sharedBed } from './garden-names.ts';
import { isRecord } from './log-fields.ts';

/** A package manager's commands for a bed, each given the bed's path quoted for the shell. */
interface PackageManager {
  readonly install: (bed: string) => string;
  readonly run: (bed: string) => string;
  readonly tool: (bed: string) => string;
}

// npm and yarn run a tool in the directory they start in, so the tool form changes into the bed.
const npxTool = (bed: string): string => `cd ${bed} && npx --no -- <tool> <args>`;
const npm: PackageManager = {
  install: (bed) => `npm --prefix ${bed} install`,
  run: (bed) => `npm --prefix ${bed} run <script> -- <args>`,
  tool: npxTool,
};
const managers: readonly (readonly [lockfile: string, manager: PackageManager])[] = [
  [
    'pnpm-lock.yaml',
    {
      install: (bed) => `pnpm -C ${bed} install --frozen-lockfile`,
      run: (bed) => `pnpm -C ${bed} run <script> <args>`,
      tool: (bed) => `pnpm -C ${bed} exec <tool> <args>`,
    },
  ],
  [
    'yarn.lock',
    {
      install: (bed) => `yarn --cwd ${bed} install --frozen-lockfile`,
      run: (bed) => `yarn --cwd ${bed} <script> <args>`,
      tool: npxTool,
    },
  ],
  ['package-lock.json', { ...npm, install: (bed) => `npm --prefix ${bed} ci` }],
];
const lockfiles = managers.map(([lockfile]) => lockfile);

function posixShellQuoted(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

function managerOf(bed: string): PackageManager {
  return managers.find(([lockfile]) => existsSync(join(bed, lockfile)))?.[1] ?? npm;
}

/** How a pass runs a package script and a tool in the bed from the checkout, and the call that returns there. */
type CommandForms = { readonly run: string; readonly tool: string; readonly back: string };

function commandForms(checkout: string, bed: string): CommandForms {
  const manager = managerOf(bed);
  const quoted = posixShellQuoted(bed);

  return { run: manager.run(quoted), tool: manager.tool(quoted), back: `cd ${posixShellQuoted(checkout)}` };
}

// The bed's lockfile comes from the base, so only a plain file is read: a link can name any file, a FIFO hangs.
function sameBytes(checkout: string, bed: string): boolean {
  return (
    existsSync(checkout) &&
    lstatSync(bed, { throwIfNoEntry: false })?.isFile() === true &&
    readFileSync(checkout).equals(readFileSync(bed))
  );
}

// The lifecycle scripts a package manager may run for the package itself on an install.
const installScripts: readonly string[] = [
  'pnpm:devPreinstall',
  'preinstall',
  'install',
  'postinstall',
  'prepublish',
  'preprepare',
  'prepare',
  'postprepare',
  'predependencies',
  'dependencies',
  'postdependencies',
];

// A workspace resolves through a link to the checkout's code, and an install script does work a link skips.
function needsOwnInstall(dir: string): boolean {
  const file = join(dir, 'package.json');
  const text = readFileSync(file, 'utf8');
  let manifest: unknown;

  try {
    manifest = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON`);
  }

  const scripts = isRecord(manifest) ? manifest['scripts'] : undefined;

  return (
    existsSync(join(dir, 'pnpm-workspace.yaml')) ||
    (isRecord(manifest) && 'workspaces' in manifest) ||
    (isRecord(scripts) && installScripts.some((name) => name in scripts))
  );
}

function mergeInto(bed: string, commitId: string, name: string): void {
  const merged = runGit(bed, ['merge', '-q', '--no-edit', commitId]);

  if (merged.status === 0) {
    return;
  }

  // A merge git refused before it began, such as over a file in the way, leaves nothing to merge by hand.
  if (!gitSucceeds(bed, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) {
    throw new Error(`${name} does not merge into ${bed}: ${gitReason(merged.stderr)}`);
  }

  gitSucceeds(bed, ['merge', '--abort']);
  throw new Error(`${name} does not merge into ${bed} cleanly; merge it there by hand, then run bed again`);
}

type Deps = 'none' | 'linked' | 'installed' | 'install';

export type BedSummary = {
  readonly bed: string;
  readonly branch: string;
  readonly start: string;
  readonly created: boolean;
} & Taken &
  CommandForms &
  ({ readonly deps: Exclude<Deps, 'install'> } | { readonly deps: 'install'; readonly install: string });

type Taken =
  | { readonly taken?: never; readonly clear?: never; readonly trusted?: never }
  /** Another clone's commits taken from a shared bed that origin's host guarded when it was fetched: none is recorded. */
  | { readonly taken?: never; readonly clear?: never; readonly trusted: true }
  | {
      readonly trusted?: never;
      /** Another clone's commits in the bed that no human has reviewed, as `<from>..<to>`. */
      readonly taken: string;
      /** The shell command a human runs once they have reviewed them. */
      readonly clear: string;
    };

// Records, before any merge, where another clone's commits the bed takes start (where they part from this clone's own)
// and end (the last of origin's tips it took), so a failed run, a stopped pass, or origin's bed deleted or shared back
// by this clone loses none of them; only a human's clear forgets them. A new bed drops an old record. Commits taken
// while no record is open, from the tip of a shared bed that origin's host guarded when a sync fetched it, are trusted
// and not recorded.
function recordTaken(top: string, { bedClass, local, hasBranch, sharedTip, guardedTip }: TakenInput): Taken {
  const found = takenCommits(top, bedClass);

  if (!hasBranch && found !== undefined) {
    dropTakenCommits(top, bedClass);
  }

  const recorded = hasBranch ? found : undefined;
  const clear = clearTakenCommand(posixShellQuoted(top), bedClass);
  const named = (taken: TakenCommits): Taken => ({ taken: `${taken.from}..${taken.to}`, clear });

  if (sharedTip === undefined || isKnownAncestor(top, sharedTip, local)) {
    return recorded === undefined ? {} : named(recorded);
  }

  if (recorded !== undefined && !isKnownAncestor(top, recorded.to, sharedTip)) {
    throw new Error(
      `origin's bed of ${bedClass} no longer holds the commits bed took, ${recorded.from}..${recorded.to}, which no ` +
        `human has reviewed; a human reviews that range in the bed, then clears it with: ${clear}`,
    );
  }

  if (recorded === undefined && guardedTip === sharedTip) {
    return { trusted: true };
  }

  const taken = { from: recorded?.from ?? git(top, ['merge-base', local, sharedTip]), to: sharedTip };
  recordTakenCommits(top, bedClass, taken);

  return named(taken);
}

type TakenInput = {
  readonly bedClass: string;
  readonly local: string;
  readonly hasBranch: boolean;
  readonly sharedTip: string | undefined;
  /** The tip of origin's bed that the last sync found guarded by origin's host. */
  readonly guardedTip: string | undefined;
};

export function makeBed(top: string, bedClass: string, base: string): BedSummary {
  const branch = bedBranch(bedClass);
  const branchRef = `refs/heads/${branch}`;
  const [start, branchTip, sharedTip, guardedTip] = objectIds(top, [
    `${base}^{commit}`,
    branchRef,
    fetchedBedRef(bedClass),
    guardedBedRef(bedClass),
  ]);

  if (start === undefined) {
    throw new Error(`the base ${base} names no commit in the repository; pass the base garden.ts open reported`);
  }

  const bed = join(top, bedFolder(bedClass));
  const hasBranch = branchTip !== undefined;
  const entry = lstatSync(bed, { throwIfNoEntry: false });

  if (
    entry !== undefined &&
    (!hasBranch || !entry.isDirectory() || optionalGit(bed, ['symbolic-ref', '-q', 'HEAD']) !== branchRef)
  ) {
    throw new Error(`${bed} is not the worktree of ${branch}; move it aside, then run bed again`);
  }

  if (hasBranch) {
    if (entry === undefined) {
      // Only the bed's own entry: prune would also drop the user's worktrees whose folders are out of reach. It fails
      // when no entry is left, which needs nothing, or when the entry is locked, which add then names.
      gitSucceeds(top, ['worktree', 'remove', bed]);
      git(top, ['worktree', 'add', '-q', bed, branch]);
    }

    if (gitSucceeds(bed, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])) {
      throw new Error(`a merge is in progress in ${bed}; finish or abort it, then run bed again`);
    }
  }

  const taken = recordTaken(top, { bedClass, local: branchTip ?? start, hasBranch, sharedTip, guardedTip });

  if (hasBranch) {
    if (sharedTip !== undefined) {
      mergeInto(bed, sharedTip, `origin's ${sharedBed(bedClass)}`);
    }

    mergeInto(bed, start, base);
  } else {
    git(top, ['worktree', 'add', '-q', '-b', branch, bed, sharedTip ?? start]);

    if (sharedTip !== undefined) {
      mergeInto(bed, start, base);
    }
  }

  const deps = plantDeps(top, bed);
  const made = { bed, branch, start, created: !hasBranch, ...taken, ...commandForms(top, bed) };

  return deps === 'install'
    ? { ...made, deps, install: managerOf(bed).install(posixShellQuoted(bed)) }
    : { ...made, deps };
}

function sharesLockfile(top: string, bed: string): boolean {
  return lockfiles.some((name) => sameBytes(join(top, name), join(bed, name)));
}

function linkable(top: string, bed: string): boolean {
  return (
    lstatSync(join(bed, 'package.json'), { throwIfNoEntry: false })?.isFile() === true &&
    existsSync(join(top, 'node_modules')) &&
    sharesLockfile(top, bed) &&
    !needsOwnInstall(bed)
  );
}

function plantDeps(top: string, bed: string): Deps {
  const entry = lstatSync(join(bed, 'node_modules'), { throwIfNoEntry: false });

  if (entry !== undefined) {
    if (!entry.isSymbolicLink()) {
      return 'installed';
    }

    if (linkable(top, bed)) {
      return 'linked';
    }

    rmSync(join(bed, 'node_modules'));
  }

  if (existsSync(join(bed, '.pnp.cjs'))) {
    return 'installed';
  }

  if (lstatSync(join(bed, 'package.json'), { throwIfNoEntry: false }) === undefined) {
    return 'none';
  }

  if (!linkable(top, bed)) {
    return 'install';
  }

  symlinkSync(join(top, 'node_modules'), join(bed, 'node_modules'), 'junction');

  return 'linked';
}
