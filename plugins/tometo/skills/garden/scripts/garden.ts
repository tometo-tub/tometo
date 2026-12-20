// The garden, kept in the repository itself: refs/tometo/log holds the queue and refs/tometo/census the census (see
// store-log.ts and store-census.ts), both shared with origin under the same refs; the beds of tended closes are shared
// as the branches tometo/beds/<class>. A bed is a worktree of the repository at .claude/worktrees/tometo-<class> on
// tometo/tend/<class>. The checkout the summaries name is the repository's main checkout.
// Usage, from the repository or any of its worktrees:
//   node garden.ts open [--base <branch>]     plant the garden log and the writer id if missing, hide the beds' folder
//                                           from git status, sync once, and resolve the base: --base, else the base of the
//                                           census after the sync, else origin's default branch (not asked of an
//                                           origin on a local path), else main, else master; prints {checkout, created,
//                                           base, seeded, shared} and reason when there is one, seeded once the log
//                                           holds a seed event, shared being the share state: local, synced,
//                                           offline, read-only or behind
//   node garden.ts sync [--census <sha> [--seeded]]
//                                           sync with origin, up to 5 tries; with --census, record the census
//                                           census.ts took of <sha> unless the garden's census is of that commit or
//                                           a later one, and with --seeded add the seed event once every seed line
//                                           of that census is queued or declined (else exit 1, naming each line
//                                           left on stderr, and record nothing); prints {shared,
//                                           events} and reason and conflicts when there are any; exit 0 in every
//                                           share state; a census another sync beat to the move stays pending, said
//                                           on stderr
//   node garden.ts bed --class <kebab> --base <base>
//                                           sync once, then, while this clone holds the claim of the class, make the
//                                           bed .claude/worktrees/tometo-<class> on tometo/tend/<class>
//                                           from origin's bed of the class when there is one, else from the base,
//                                           or merge origin's bed and the base into the bed that exists; start is
//                                           the base's commit; prints {bed, branch, start, created, run, tool,
//                                           back, deps, taken?, clear?, trusted?}: taken the range of origin's bed
//                                           commits no human has reviewed yet, clear the command that forgets them,
//                                           trusted instead when GitHub guarded the tip a sync fetched; run and
//                                           tool the forms that run a package script and a tool in the bed from
//                                           the checkout (for this bed's package manager, with <script>, <tool>
//                                           and <args> to fill in), back the call that
//                                           returns to the checkout after a tool form that starts with cd, deps
//                                           being none, linked (to the checkout's node_modules), installed or
//                                           install, and with install the command that installs the bed's
//                                           dependencies
// Exit 0 on success, 1 when bed finds user.name or user.email unset, cannot check the claim or this clone does not hold
// it, or when sync --census has no census of <sha> to record and the garden's census is not of <sha> or a later commit
// (nothing is synced or seeded then), 2 on a usage error, no garden, a git error, a census it cannot use, or a bed
// whose origin's bed no longer holds the taken commits no human has reviewed.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainModule, printableReason, processIo, runCommand } from './cli.ts';
import type { Io } from './cli.ts';
import { claimRefusalLine } from './weeds-claim.ts';
import { git, gitSucceeds, optionalGit, refTip, runGit } from './store-git.ts';
import { append, logRef, plantWriter, readLog, requireGarden, checkoutOf, startLog, withWriter } from './store-log.ts';
import type { Located, Clone } from './store-log.ts';
import { censusRef, holdsCensusCovering, readableCensus } from './store-census.ts';
import { seedLinesIn, seedLinesLeft } from './census-seed.ts';
import { makeBed } from './garden-bed.ts';
import { bedFolder, bedsFolder } from './garden-names.ts';
import type { BedSummary } from './garden-bed.ts';
import { sync, syncTries } from './store-sync.ts';
import type { ShareState, SyncResult } from './store-sync.ts';
import { replay } from './log.ts';
import { classPattern, escapeUnprintable, objectIdPattern } from './log-fields.ts';

export interface BaseFacts {
  readonly base: string | undefined;
  readonly censusRev: string | undefined;
  readonly originHead: string | undefined;
  readonly originIsLocal: boolean;
  readonly branches: readonly string[];
  readonly originBranchNames: readonly string[];
}

export function resolveBase(facts: BaseFacts): string {
  const originOnly = (name: string): boolean =>
    !facts.branches.includes(name) && facts.originBranchNames.includes(name);
  const ref = (name: string): string => (originOnly(name) ? `origin/${name}` : name);

  if (facts.base !== undefined) {
    return ref(facts.base);
  }

  // A census taken with --base HEAD or a commit id records it too, and that is no base for another clone.
  const recordedBranch = [...facts.branches, ...facts.originBranchNames].find((name) => name === facts.censusRev);

  if (recordedBranch !== undefined) {
    return ref(recordedBranch);
  }

  // A clone of a local path takes its origin/HEAD from whatever the source had checked out.
  if (facts.originHead !== undefined && !facts.originIsLocal) {
    return ref(facts.originHead);
  }

  return ref(facts.branches.includes('main') || originOnly('main') ? 'main' : 'master');
}

const bedsLine = `/${bedsFolder}/`;

/** What open says on stderr about the beds' folder, for each way the repository's ignore rules leave it. */
export const bedsNotes = {
  gitOnly: `add ${bedsLine} to .gitignore: the beds are hidden from git alone, and tools such as Prettier read only that file`,
  letBackIn: `a .gitignore lets ${bedsLine} back in, so git status lists the beds; ignore that folder there`,
} as const;

// Which ignore rule hides the beds from git: the root .gitignore, which tools such as Prettier also read, another
// one (info/exclude, a nested or the global file), or none. Any other refusal, such as for a path past a link when
// .claude is one, counts as the root .gitignore: git lists nothing behind a link, so there is nothing to do.
function bedsHiddenBy(top: string): 'root-gitignore' | 'other' | 'none' {
  // Stryker disable next-line StringLiteral: the class name only makes a bed's path; the rules that hide one bed hide them all
  const aBed = bedFolder('bed');
  // -z keeps a source path unquoted; it needs --stdin.
  const result = runGit(top, ['check-ignore', '-z', '-v', '--no-index', '--stdin'], {
    readsOnly: true,
    input: `${aBed}/\0`,
  });

  if (result.status === 1) {
    return 'none';
  }

  return result.status !== 0 || result.stdout.split('\0')[0] === '.gitignore' ? 'root-gitignore' : 'other';
}

// The beds' worktrees sit in the checkout, so git status must not list them: the repository's ignore rules, or else
// a line this adds to its info/exclude once. Returns the note open prints while the root .gitignore does not hide them.
function excludeBeds(top: string): string | undefined {
  const hidden = bedsHiddenBy(top);

  if (hidden !== 'none') {
    return hidden === 'root-gitignore' ? undefined : bedsNotes.gitOnly;
  }

  const exclude = git(top, ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'], { readsOnly: true });
  const text = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';

  if (!text.split(/\r?\n/).includes(bedsLine)) {
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `${text === '' || text.endsWith('\n') ? '' : '\n'}${bedsLine}\n`);
  }

  // Only a negation in a .gitignore, which outranks info/exclude, can keep the beds listed past that line.
  return bedsHiddenBy(top) === 'none' ? bedsNotes.letBackIn : bedsNotes.gitOnly;
}

function baseFacts(top: string, base: string | undefined): BaseFacts {
  const originUrl = optionalGit(top, ['remote', 'get-url', 'origin'], { readsOnly: true });
  const targetOf = new Map(
    git(top, ['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/heads', 'refs/remotes/origin'], {
      readsOnly: true,
    })
      .split('\n')
      .map((line) => [line.slice(0, line.indexOf('\0')), line.slice(line.indexOf('\0') + 1)] as const),
  );
  const under = (prefix: string): readonly string[] =>
    [...targetOf.keys()].filter((ref) => ref.startsWith(prefix)).map((ref) => ref.slice(prefix.length));
  const originPrefix = 'refs/remotes/origin/';
  const originHeadTarget = targetOf.get(`${originPrefix}HEAD`);

  return {
    originIsLocal: originUrl !== undefined && (originUrl.startsWith('file:') || existsSync(resolve(top, originUrl))),
    base,
    // Stryker disable ConditionalExpression: with --base the census goes unread; reading it costs one git process, which only store-git-processes.test.ts counts, in a child process mutation testing cannot see
    censusRev: base === undefined ? readableCensus(top, censusRef)?.rev : undefined,
    // Stryker restore ConditionalExpression
    originHead: originHeadTarget?.startsWith(originPrefix) ? originHeadTarget.slice(originPrefix.length) : undefined,
    branches: under('refs/heads/'),
    originBranchNames: under(originPrefix).filter((name) => name !== 'HEAD'),
  };
}

const shellSafeRef = /^[\w.+@][\w./+@-]*$/;

interface Planted {
  readonly checkout: string;
  readonly created: boolean;
  readonly base: string | undefined;
}

interface OpenSummary extends Planted {
  readonly base: string;
  readonly seeded: boolean;
  readonly shared: ShareState;
  readonly reason: string | undefined;
}

interface SyncSummary {
  readonly shared: ShareState;
  readonly events: number;
  readonly reason: string | undefined;
  readonly conflicts: readonly string[] | undefined;
}

function checkedBase(top: string, requested: string | undefined): string {
  const base = resolveBase(baseFacts(top, requested));

  if (!shellSafeRef.test(base)) {
    throw new Error(`the base ${base} has characters a shell would expand; pass --base <branch>`);
  }

  if (refTip(top, `${base}^{commit}`) === undefined) {
    throw new Error(`the base ${base} names no branch or commit in the repository; pass --base <branch>`);
  }

  return base;
}

// An explicit --base is checked before the garden is planted; without one, the base waits for the census the sync
// fetches.
function openGarden(repository: string, requested: string | undefined): Planted {
  const base = requested === undefined ? undefined : checkedBase(repository, requested);
  const created = refTip(repository, logRef) === undefined;

  if (created) {
    startLog({ path: repository });
  }

  plantWriter(repository);

  return { checkout: repository, created, base };
}

function checkBed(repository: string, bedClass: string, base: string): void {
  if (!classPattern.test(bedClass)) {
    throw new Error(`--class must be a kebab-case class id, got ${bedClass}`);
  }

  if (!shellSafeRef.test(base)) {
    throw new Error(`the base ${base} is not a branch name; pass the base garden.ts open reported`);
  }

  requireGarden(repository);
}

function bedRefusal(io: Io, clone: Clone, bedClass: string, now: Date): string | undefined {
  const shared = sync(clone, { attempts: syncTries.quick }, now);
  reportSync(io, shared);

  return claimRefusalLine(clone, bedClass, shared, now);
}

/** Appends the seed event once every line of the seed list is queued or declined; returns the lines left. */
function recordSeed(clone: Clone, sha: string, now: Date): readonly string[] {
  return append(
    clone,
    (replica) => {
      if (replay(replica.events, now).seeded) {
        return { drafts: [], left: [] };
      }

      const left = seedLinesLeft(seedLinesIn(clone.path, sha), replica.events).map((seed) => seed.line);

      return { drafts: left.length > 0 ? [] : [{ op: 'seed', sha }], left };
    },
    now,
  ).left;
}

type Command =
  | { readonly command: 'open'; readonly base: string | undefined }
  | { readonly command: 'sync'; readonly census: string | undefined; readonly seeded: boolean }
  | { readonly command: 'bed'; readonly bedClass: string; readonly base: string };

function parseCommand(
  positionals: readonly string[],
  values: {
    readonly base?: string | undefined;
    readonly class?: string | undefined;
    readonly census?: string | undefined;
    readonly seeded: boolean;
  },
): Command | undefined {
  const [command] = positionals;
  const noCensus = values.census === undefined && !values.seeded;

  if (positionals.length !== 1) {
    return undefined;
  }

  if (command === 'open' && values.class === undefined && noCensus) {
    return { command, base: values.base };
  }

  if (
    command === 'sync' &&
    values.base === undefined &&
    values.class === undefined &&
    (values.census === undefined ? !values.seeded : objectIdPattern.test(values.census))
  ) {
    return { command, census: values.census, seeded: values.seeded };
  }

  if (command === 'bed' && values.class !== undefined && values.base !== undefined && noCensus) {
    return { command, bedClass: values.class, base: values.base };
  }

  return undefined;
}

function reportSync(io: Io, result: SyncResult): void {
  result.notes.forEach((note) => {
    io.err(`garden: ${note}\n`);
  });
}

function gardenCommand(argv: readonly string[], io: Io): number {
  const { positionals, values } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      base: { type: 'string' },
      class: { type: 'string' },
      census: { type: 'string' },
      seeded: { type: 'boolean', default: false },
    },
  });
  const parsed = parseCommand(positionals, values);

  if (parsed === undefined) {
    io.err(
      'usage: garden.ts open [--base <branch>] | garden.ts sync [--census <sha> [--seeded]] | garden.ts bed --class <kebab> --base <base>\n',
    );

    return 2;
  }

  const located = checkoutOf(io.cwd);
  const now = new Date();

  switch (parsed.command) {
    case 'open': {
      return printSummary(io, openCommand(io, located, parsed.base, now));
    }
    case 'sync': {
      return syncCommand(io, located, parsed.census, parsed.seeded, now);
    }
    case 'bed': {
      return bedCommand(io, located, parsed.bedClass, parsed.base, now);
    }
  }
}

function printSummary(io: Io, summary: OpenSummary | SyncSummary | BedSummary): number {
  io.out(`${JSON.stringify(summary)}\n`);

  return 0;
}

function openCommand(io: Io, located: Located, requested: string | undefined, now: Date): OpenSummary {
  const opened = openGarden(located.path, requested);
  const bedsNote = excludeBeds(located.path);

  if (bedsNote !== undefined) {
    io.err(`garden: ${bedsNote}\n`);
  }

  const shared = sync(withWriter(located), { attempts: syncTries.quick }, now);
  reportSync(io, shared);
  const seeded = replay(readLog(located).events, now).seeded;
  // Without --base, the base can come from the census this sync just fetched.
  const base = opened.base ?? checkedBase(located.path, undefined);

  return { ...opened, base, seeded, shared: shared.state, reason: printableReason(shared) };
}

function syncCommand(io: Io, located: Located, census: string | undefined, seeded: boolean, now: Date): number {
  requireGarden(located.path);

  if (census !== undefined && !holdsCensusCovering(located, census)) {
    io.err(`garden: no census of ${census} to record: run census.ts --rev ${census} first\n`);

    return 1;
  }

  const left = seeded && census !== undefined ? recordSeed(withWriter(located), census, now) : [];

  if (left.length > 0) {
    left.forEach((line) => {
      io.err(`garden: seed line neither queued nor declined: ${escapeUnprintable(line)}\n`);
    });

    return 1;
  }

  return printSummary(io, syncAndReport(io, located, census, now));
}

function syncAndReport(io: Io, located: Located, census: string | undefined, now: Date): SyncSummary {
  const clone = withWriter(located);
  const shared = sync(clone, { attempts: syncTries.sharing, census }, now);
  reportSync(io, shared);
  shared.skipped.forEach((path) => {
    io.err(`garden: skipped ${escapeUnprintable(path)}: not an event file\n`);
  });

  return {
    shared: shared.state,
    events: shared.pushedEvents,
    reason: printableReason(shared),
    conflicts: shared.conflicts.length === 0 ? undefined : shared.conflicts,
  };
}

// Whether git would make up a commit's author or committer from the machine's login and host name.
function guessesIdentity(top: string): boolean {
  return ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'].some(
    (ident) => !gitSucceeds(top, ['-c', 'user.useConfigOnly=true', 'var', ident], { readsOnly: true }),
  );
}

function bedCommand(io: Io, located: Located, bedClass: string, base: string, now: Date): number {
  checkBed(located.path, bedClass, base);

  if (guessesIdentity(located.path)) {
    io.err(
      'garden: bed: set user.name and user.email first (git config user.email <address>): ' +
        "git would make the bed's commits an identity from this machine's login and host name\n",
    );

    return 1;
  }

  const refusal = bedRefusal(io, withWriter(located), bedClass, now);

  if (refusal !== undefined) {
    io.err(`garden: bed: ${refusal}\n`);

    return 1;
  }

  return printSummary(io, makeBed(located.path, bedClass, base));
}

export function run(argv: readonly string[], io: Io): number {
  return runCommand('garden', io, () => gardenCommand(argv, io));
}

if (isMainModule(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2), processIo());
}
