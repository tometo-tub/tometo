// Sharing with origin: fetch origin's garden refs, merge its log into the local one, give back claims a sync lost, settle
// the census, and push the log, the census and the beds.
import type { SpawnSyncReturns } from 'node:child_process';
import { fetchedBedsNamespace, fetchedNamespace, sharedBedRefs, sharedNamespace } from './garden-names.ts';
import { eventPathPattern, parseEvent, planGiveBack, releasesOfLostClaims } from './log.ts';
import { escapeUnprintable } from './log-fields.ts';
import type { LostClaim } from './log.ts';
import { bedTips, checkBedGuards, markUnpushed, planBeds, pushBeds } from './store-beds.ts';
import type { BedGuardCheck } from './store-beds.ts';
import { sharedBedGuard } from './garden-host.ts';
import {
  censusNotes,
  censusRef,
  finishPendingCensus,
  leaseOnFetchedCensus,
  localCensusOf,
  settleCensus,
} from './store-census.ts';
import type { CensusTips, Recorded } from './store-census.ts';
import {
  catFileBatch,
  configValue,
  git,
  gitReason,
  isAncestor,
  moveRefIfStill,
  networkGit,
  networkTimeoutMs,
  objectIds,
  optionalGit,
  pushReport,
  timedOut,
} from './store-git.ts';
import {
  append,
  formatOf,
  logFormat,
  logRef,
  lostToAnotherWriter,
  noLogAt,
  readReplica,
  writeLogIfStill,
} from './store-log.ts';
import type { Located, LostToAnotherWriter, Clone } from './store-log.ts';

const shareKey = 'tometo.share';

const sharedLogRef = `${fetchedNamespace}log`;

const sharedCensusRef = `${fetchedNamespace}census`;

// git knows the empty tree of either object format without holding it.
function emptyTreeLike(oid: string): string {
  return oid.length === 64
    ? '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321'
    : '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
}

interface Change {
  readonly status: string;
  /** Whether the shared log holds a file at the path, not a submodule, a symbolic link or nothing. */
  readonly sharedFile: boolean;
  readonly sharedOid: string;
  readonly localOid: string;
  readonly path: string;
}

// diff-tree -z prints each change as ":<mode> <mode> <oid> <oid> <status>" and its path, NUL after each.
function diffTree(repository: string, shared: string, local: string): readonly Change[] {
  const fields = git(repository, ['diff-tree', '-r', '--no-renames', '-z', shared, local], { readsOnly: true }).split(
    '\0',
  );

  return Array.from({ length: Math.floor(fields.length / 2) }, (_, index) => {
    // Stryker disable next-line StringLiteral: diff-tree prints five fields and a path for every change, so no default applies
    const [meta = '', path = ''] = fields.slice(
      index * 2,
      // Stryker disable next-line MuirProteusJsNumericLiteral: equivalent, an end past the pair reads the same, as only the first two fields are taken
      index * 2 + 2,
    );
    // Stryker disable next-line StringLiteral: as above
    const [sharedMode = '', , sharedOid = '', localOid = '', status = ''] = meta.split(' ');

    return { status, sharedFile: sharedMode.startsWith(':100'), sharedOid, localOid, path };
  });
}

interface Outcome {
  readonly pushedEvents: number;
  readonly conflicts: readonly string[];
  readonly skipped: readonly string[];
  /**
   * What the sync left out, gave back or could not share, one line each, in the order a command prints them on stderr.
   * Every command that reports a sync prints all of them.
   */
  readonly notes: readonly string[];
}

export type SyncResult =
  | (Outcome & { readonly state: 'local'; readonly reason?: undefined })
  | (Outcome & { readonly state: 'behind'; readonly reason: string })
  | (Outcome & { readonly state: 'offline'; readonly reason: string })
  | (Outcome & { readonly state: 'read-only'; readonly reason: string })
  | (Outcome & { readonly state: 'synced'; readonly reason?: undefined });

export type ShareState = SyncResult['state'];

export interface SyncOptions {
  readonly attempts: number;
  readonly wait?: ((ms: number) => void) | undefined;
  readonly timeoutMs?: number;
  readonly census?: string | undefined;
  /** How origin's host guards a shared bed; GitHub's rules by default. */
  readonly guard?: BedGuardCheck | undefined;
}

/** The sync options a test may set: how a sync waits between tries, and its time limit. */
export type SyncSeams = Pick<SyncOptions, 'wait' | 'timeoutMs'>;

const nothingMerged = { pushedEvents: 0, conflicts: [], skipped: [] } as const;

const nothingShared = { ...nothingMerged, notes: [] } as const;

// The notes a try learned that a sync reports after its census notes: the claims the try gave back, which the tries
// add up, and the beds it could not push.
interface Learned {
  readonly givenBack: readonly string[];
  readonly unpushedBeds: readonly string[];
}

const nothingLearned = { givenBack: [], unpushedBeds: [] } as const;

const nothingTried = { ...nothingShared, ...nothingLearned } as const;

interface Leaving {
  readonly path: string;
  readonly localOid: string;
}

interface Merged {
  readonly upToDate: boolean;
  readonly pushedEvents: number;
  readonly conflicts: readonly string[];
  readonly skipped: readonly string[];
  readonly leaving: readonly Leaving[];
}

interface Tips {
  readonly shared: string | undefined;
  readonly local: string;
  readonly sharedFormatFile: string | undefined;
  readonly localFormatFile: string | undefined;
}

function refuseUnreadableSharedLog(repository: string, { shared, sharedFormatFile, localFormatFile }: Tips): void {
  if (shared === undefined) {
    return;
  }

  if (sharedFormatFile === undefined) {
    throw new Error(
      `the shared ${logRef} on origin is not a garden log (a commit holding garden.json); delete or fix it on origin`,
    );
  }

  if (sharedFormatFile !== localFormatFile) {
    const format = formatOf(git(repository, ['cat-file', 'blob', sharedFormatFile], { readsOnly: true }));

    if (format !== logFormat) {
      throw new Error(
        `the shared ${logRef} is in format ${String(format)} and this version reads format ${String(logFormat)}; update tometo`,
      );
    }
  }
}

function mergeOnce(checkout: Located, tips: Tips): Merged | LostToAnotherWriter {
  refuseUnreadableSharedLog(checkout.path, tips);
  const { shared, local } = tips;

  if (shared === local) {
    return { upToDate: true, ...nothingMerged, leaving: [] };
  }

  const changes = diffTree(checkout.path, shared ?? emptyTreeLike(local), local);
  const leaving = changes
    .filter(({ status, path }) => status === 'A' && eventPathPattern.test(path))
    .map(({ path, localOid }) => ({ path, localOid }));
  const pushedEvents = leaving.length;

  if (shared === undefined || isAncestor(checkout.path, shared, local)) {
    return { upToDate: false, ...nothingMerged, pushedEvents, leaving };
  }

  const fromShared = changes.filter(({ status }) => status !== 'A');
  const copied = fromShared.filter(
    ({ path, sharedFile }) => sharedFile && (path === 'garden.json' || eventPathPattern.test(path)),
  );
  const conflicts = copied.filter(({ status }) => status === 'M').map(({ path }) => path);
  const skipped = fromShared.filter((change) => !copied.includes(change)).map(({ path }) => path);
  const localAddsNothing = !changes.some(({ status }) => status === 'A');

  if (copied.length === fromShared.length && localAddsNothing) {
    return moveRefIfStill(checkout.path, logRef, shared, local)
      ? { upToDate: true, pushedEvents: 0, conflicts, skipped, leaving: [] }
      : lostToAnotherWriter;
  }

  return writeLogIfStill(
    checkout,
    local,
    copied.map(({ path, sharedOid }) => ({ path, oid: sharedOid })),
    shared,
  )
    ? { upToDate: false, pushedEvents, conflicts, skipped, leaving }
    : lostToAnotherWriter;
}

// Stryker disable next-line MuirProteusJsNumericLiteral: how many tries a merge spends is policy; the bound is tested through mergeShared's tries
const mergeTries = 50;

export function mergeShared(
  checkout: Located,
  tries = mergeTries,
): Merged & { readonly census: CensusTips; readonly sharedTip: string | undefined } {
  for (let attempt = 1; ; attempt += 1) {
    const [shared, local, sharedFormatFile, localFormatFile, localCensus, sharedCensus] = objectIds(checkout.path, [
      sharedLogRef,
      logRef,
      `${sharedLogRef}^{commit}:garden.json`,
      `${logRef}:garden.json`,
      censusRef,
      sharedCensusRef,
    ]);

    if (local === undefined) {
      throw noLogAt(checkout.path);
    }

    const merged = mergeOnce(checkout, { shared, local, sharedFormatFile, localFormatFile });

    if (merged !== lostToAnotherWriter) {
      return { ...merged, census: { local: localCensus, shared: sharedCensus }, sharedTip: shared };
    }

    if (attempt >= tries) {
      throw new Error(`${logRef} kept moving; ${String(tries)} tries to merge the shared log failed`);
    }
  }
}

export function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// A push lost to another writer: a fast-forward or lease refused by this git, or the remote's ref moved or locked
// under it, which an atomic push reports as a failed transaction. Only a ref the push left as it was has such a summary.
const lostRace =
  /\[rejected\]|\[remote rejected\] \(.*(?:cannot lock ref|old value|failed to update|atomic transaction failed)/;

export function lostRaceOf(porcelain: string): string | undefined {
  const refs = [...pushReport(porcelain)];
  // A ref origin refused for its own reason makes the other refs of an atomic push report a failed transaction too.
  const refused = refs.some(([, { flag, summary }]) => flag === '!' && !lostRace.test(summary));
  const lost = refs.find(([, { summary }]) => lostRace.test(summary));

  return refused || lost === undefined ? undefined : `${lost[0]}: ${lost[1].summary}`;
}

function declined(porcelain: string): boolean {
  return [...pushReport(porcelain).values()].some(({ flag }) => flag === '!');
}

// A fetch lost to another sync of this repository, which held or moved a fetched ref first.
const lostFetchedRefLocks = [fetchedNamespace, fetchedBedsNamespace].map(
  (namespace) => `cannot lock ref '${namespace}`,
);

interface Failure {
  readonly state: 'behind' | 'offline' | 'read-only';
  readonly reason: string;
}

// A network git that timed out is offline; one that failed otherwise is sorted by what it was refused for.
function failureOf(
  result: SpawnSyncReturns<string>,
  refusal: (refused: SpawnSyncReturns<string>) => Failure,
): Failure | undefined {
  if (timedOut(result)) {
    return { state: 'offline', reason: 'timed out' };
  }

  return result.status === 0 ? undefined : refusal(result);
}

function fetchRefusal({ stderr }: SpawnSyncReturns<string>): Failure {
  const lost = lostFetchedRefLocks.some((lock) => stderr.includes(lock));

  return { state: lost ? 'behind' : 'offline', reason: gitReason(stderr) };
}

function pushRefusal({ stdout, stderr }: SpawnSyncReturns<string>): Failure {
  const lost = lostRaceOf(stdout);

  if (lost !== undefined) {
    return { state: 'behind', reason: lost };
  }

  return { state: declined(stdout) ? 'read-only' : 'offline', reason: gitReason(stderr) };
}

// How many tries a command's sync spends: one for a quick look at origin, before planning or after a share already
// failed, and more, each after a longer wait, to share what the command wrote.
export const syncTries = {
  // Stryker disable next-line MuirProteusJsNumericLiteral: how many tries a sync spends is policy; the bound is tested through attempts
  quick: 1,
  // Stryker disable next-line MuirProteusJsNumericLiteral: as above
  sharing: 5,
} as const;

export function isShared(result: SyncResult): boolean {
  return result.state === 'synced' || result.state === 'local';
}

export function sync(clone: Clone, options: SyncOptions, now = new Date()): SyncResult {
  const { result, recorded, givenBack, unpushedBeds } = syncWithOrigin(clone, options, now);

  const stillPending =
    options.census === undefined || finishPendingCensus(clone, options.census, recorded) !== lostToAnotherWriter
      ? []
      : [`another sync moved the census first; the census of ${options.census} stays pending for the next sync`];

  // The notes of the last try's census come first, then the pending census, the claims every try gave back, and the
  // beds the last try could not push.
  return { ...result, notes: [...result.notes, ...stillPending, ...givenBack, ...unpushedBeds] };
}

const origin = 'origin\t';

// git remote -v prints a remote's first fetch URL and each push URL as git remote get-url does, rewritten by
// url.<base>.insteadOf and pushInsteadOf; the fetch line ends in " [<filter>]" when the remote has a partial clone
// filter. It lists only remotes the config defines, so an origin kept only in the legacy .git/remotes or .git/branches
// files, which git has marked for removal, reads as no origin.
function originUrls(checkout: string): { readonly fetchUrl: string; readonly pushUrl: string } | undefined {
  const lines = git(checkout, ['remote', '-v'], { readsOnly: true })
    .split('\n')
    .filter((line) => line.startsWith(origin))
    .map((line) => line.slice(origin.length));
  const filter = configValue(checkout, 'remote.origin.partialclonefilter');
  const urlEndingIn = (end: string): string | undefined =>
    lines.find((line) => line.endsWith(end))?.slice(0, -end.length);
  const fetchUrl = urlEndingIn(` (fetch)${filter === undefined ? '' : ` [${filter}]`}`);
  const pushUrl = urlEndingIn(' (push)');

  // A URL may hold a newline, which git remote -v prints as is, so another remote can list lines that read as origin's.
  return fetchUrl === undefined ||
    pushUrl === undefined ||
    configValue(checkout, 'remote.origin.url') === undefined ||
    refusesCredentials(checkout)
    ? undefined
    : { fetchUrl, pushUrl };
}

// git remote -v lists a URL that holds a password whatever transfer.credentialsInUrl says; with the key set, git remote
// get-url decides: under die it refuses such a URL, and under a value git does not know, every origin.
function refusesCredentials(checkout: string): boolean {
  return (
    configValue(checkout, 'transfer.credentialsinurl') !== undefined &&
    optionalGit(checkout, ['remote', 'get-url', 'origin'], { readsOnly: true }) === undefined
  );
}

// Unset, the garden is shared; a value goes to git, which reads each spelling it takes (the run's config list holds
// an empty value and a key with no value alike, which git reads as false and true).
function shared(checkout: string): boolean {
  return (
    configValue(checkout, shareKey) === undefined ||
    git(checkout, ['config', '--type=bool', shareKey], { readsOnly: true }) === 'true'
  );
}

// What a try that settled the census recorded of the pending one.
type Tried = SyncResult & Learned & { readonly recorded?: Recorded | undefined };

function syncWithOrigin(
  clone: Clone,
  { attempts, wait = sleep, timeoutMs = networkTimeoutMs, census: pendingSha, guard = sharedBedGuard }: SyncOptions,
  now: Date,
): Learned & { readonly result: SyncResult; readonly recorded: Recorded | undefined } {
  const urls = originUrls(clone.path);

  if (urls === undefined || !shared(clone.path)) {
    return { result: { state: 'local', ...nothingShared }, recorded: undefined, ...nothingLearned };
  }

  const { fetchUrl, pushUrl } = urls;
  let givenBack: readonly string[] = [];
  let conflicts: readonly string[] = [];
  let skipped: readonly string[] = [];

  for (let attempt = 1; ; attempt += 1) {
    const {
      recorded,
      givenBack: givenBackThisTry,
      unpushedBeds,
      ...result
    } = syncOnce(clone, { fetchUrl, pushUrl, timeoutMs, pendingSha, now, guard });
    givenBack = [...givenBack, ...givenBackThisTry];
    // A try keeps the shared content of each conflict, so a later try lists the path again only after origin changed it
    // again; a skipped file stays skipped on every try, so the tries list it once.
    conflicts = [...conflicts, ...result.conflicts];
    skipped = [...new Set([...skipped, ...result.skipped])];

    if (result.state !== 'behind' || attempt >= attempts) {
      return { result: { ...result, conflicts, skipped }, recorded, givenBack, unpushedBeds };
    }

    wait(2 ** (attempt - 1) * 1000 * (0.5 + Math.random()));
  }
}

interface Attempt {
  readonly fetchUrl: string;
  readonly pushUrl: string;
  readonly timeoutMs: number;
  readonly pendingSha: string | undefined;
  readonly now: Date;
  readonly guard: BedGuardCheck;
}

interface GivenBack {
  readonly lost: readonly LostClaim[];
  readonly released: number;
}

function giveBackLosingClaims(
  clone: Clone,
  sharedTip: string | undefined,
  leaving: readonly Leaving[],
  now: Date,
): GivenBack {
  if (leaving.length === 0) {
    return { lost: [], released: 0 };
  }

  const events = catFileBatch(clone.path, leaving, ({ localOid }) => localOid).flatMap(([{ path }, object]) => {
    if (object.kind !== 'blob') {
      return [];
    }

    const event = parseEvent(path, object.text);

    return typeof event === 'string' ? [] : [event];
  });
  const lost = planGiveBack(
    events,
    () => (sharedTip === undefined ? [] : readReplica(clone.path, sharedTip).events),
    clone.writer,
    now,
  );

  if (lost.length === 0) {
    return { lost, released: 0 };
  }

  const { drafts } = append(clone, (replica) => ({ drafts: releasesOfLostClaims(replica.events, lost) }), now);

  return { lost, released: drafts.length };
}

// A try lost to another writer ends behind, which the next try, if any, takes up.
function syncOnce(clone: Clone, attempt: Attempt): Tried {
  const { fetchUrl, pushUrl, timeoutMs, pendingSha } = attempt;
  const fetched = networkGit(
    clone,
    [
      'fetch',
      '--prune',
      '--no-tags',
      '--no-write-fetch-head',
      '--end-of-options',
      fetchUrl,
      `+${sharedNamespace}*:${fetchedNamespace}*`,
      `+${sharedBedRefs}*:${fetchedBedsNamespace}*`,
    ],
    timeoutMs,
  );

  const fetchFailure = failureOf(fetched, fetchRefusal);

  if (fetchFailure !== undefined) {
    return { ...fetchFailure, ...nothingTried };
  }

  const { upToDate, census: censusTips, sharedTip, leaving, ...mergedLog } = mergeShared(clone);
  const given = giveBackLosingClaims(clone, sharedTip, leaving, attempt.now);
  const found = {
    conflicts: mergedLog.conflicts,
    skipped: mergedLog.skipped,
    givenBack: given.lost.map(({ claim, owner }) => `gave back the claim of ${claim.class}; ${owner.holder} holds it`),
  };
  const settledCensus = settleCensus(clone, censusTips, pendingSha);

  if (settledCensus === lostToAnotherWriter) {
    return {
      state: 'behind',
      reason: 'another sync in this repository moved the census first',
      ...nothingTried,
      ...found,
    };
  }

  const { recorded, ...settled } = settledCensus;
  const pushedEvents = mergedLog.pushedEvents + given.released;
  const newerCensus = settled.local === censusTips.shared ? undefined : settled.local;
  const localCensus = newerCensus === undefined ? undefined : localCensusOf(clone, newerCensus);
  const censusAhead = localCensus === 'to push';
  const merged = {
    ...mergedLog,
    ...found,
    pushedEvents,
    notes: censusNotes(settled.ignored, localCensus),
  };

  const tips = bedTips(clone);
  checkBedGuards(clone, tips, fetchUrl, attempt.guard);
  const beds = markUnpushed(clone, planBeds(clone, tips, leaving));

  const pushed =
    upToDate && !censusAhead
      ? undefined
      : networkGit(
          clone,
          [
            'push',
            '--porcelain',
            '--atomic',
            ...(censusAhead ? [leaseOnFetchedCensus(censusTips.shared)] : []),
            '--end-of-options',
            pushUrl,
            ...(upToDate ? [] : [`${logRef}:${logRef}`]),
            ...(censusAhead ? [`${censusRef}:${censusRef}`] : []),
          ],
          timeoutMs,
        );
  const pushFailure = pushed === undefined ? undefined : failureOf(pushed, pushRefusal);

  if (pushFailure === undefined) {
    return {
      state: 'synced',
      ...merged,
      unpushedBeds: pushBeds(clone, beds, attempt).map(escapeUnprintable),
      recorded,
    };
  }

  // A read-only origin still reports the census notes; a push that did not reach origin reports none.
  return {
    ...pushFailure,
    ...nothingTried,
    ...found,
    notes: pushFailure.state === 'read-only' ? merged.notes : [],
    recorded,
  };
}
