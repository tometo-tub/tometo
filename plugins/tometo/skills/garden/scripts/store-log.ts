// The garden and its log: which repository holds it, and how events are read from and appended to refs/tometo/log.
import { randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { z } from 'zod';
import { sharedNamespace } from './garden-names.ts';
import { hasText, holdsWhole } from './log-fields.ts';
import { eventPath, maxClockOf, parseEvent, stamp } from './log.ts';
import type { EventDraft, GardenEvent } from './log.ts';
import { catFileBatch, configValue, forgetConfig, git, mainCheckout, refTip, runGit, treeAt } from './store-git.ts';

export const logRef = `${sharedNamespace}log`;

export const logFormat = 1;

function data(text: string): string {
  return `data ${String(Buffer.byteLength(text))}\n${text}\n`;
}

function identityPart(checkout: string, key: string): string | undefined {
  const value = configValue(checkout, key);

  if (value !== undefined && /[\n<>]/.test(value)) {
    throw new Error(`${key} holds a line break, < or >, which a commit cannot name; change it`);
  }

  return value;
}

function identity(checkout: string, whose: 'author' | 'committer', now: string): string {
  const name = identityPart(checkout, 'tometo.name');
  const email = identityPart(checkout, 'tometo.email');
  const who = name === undefined || email === undefined ? 'tometo <>' : `${name} <${email}>`;

  return `${whose} ${who} ${now}\n`;
}

type CommitFile = { readonly path: string; readonly text: string } | { readonly path: string; readonly oid: string };

// A fast-import stream of one commit to ref, on the first parent given and merging the others, authored and
// committed as the checkout's garden identity.
export function commitStream(
  { path }: Located,
  ref: string,
  message: string,
  files: readonly CommitFile[],
  parents: readonly string[] = [],
): string {
  const nowInUtc = `@${String(Math.floor(Date.now() / 1000))} +0000`;

  return [
    `commit ${ref}\n`,
    identity(path, 'author', nowInUtc),
    identity(path, 'committer', nowInUtc),
    data(message),
    ...parents.map((parent, index) => `${index === 0 ? 'from' : 'merge'} ${parent}\n`),
    ...files.map((file) =>
      'oid' in file ? `M 100644 ${file.oid} ${file.path}\n` : `M 100644 inline ${file.path}\n${data(file.text)}`,
    ),
    'done\n',
  ].join('');
}

// Stryker disable next-line StringLiteral: callers compare a result with this constant, never with its text
export const lostToAnotherWriter = 'lost to another writer';
export type LostToAnotherWriter = typeof lostToAnotherWriter;

// fast-import moves the ref only by fast-forward, so a commit planned on the tip lands only while the ref names it,
// and a first commit lands only where there is no log. A merge parent adds history, not files: the tree is the tip's
// plus the files given.
export function writeLogIfStill(
  checkout: Located,
  tip: string | undefined,
  files: readonly CommitFile[],
  merge?: string,
): boolean {
  const parents = [...(tip === undefined ? [] : [tip]), ...(merge === undefined ? [] : [merge])];
  const imported = runGit(checkout.path, ['fast-import', '--quiet', '--done', '--date-format=rfc2822'], {
    input: commitStream(checkout, logRef, 'garden: log\n', files, parents),
  });

  if (imported.status === 0) {
    return true;
  }

  if (refTip(checkout.path, logRef) === tip) {
    throw new Error(`git fast-import ${logRef}: ${imported.stderr.trim()}`);
  }

  return false;
}

export const writerKey = 'tometo.writer';

export function startLog(checkout: Located): void {
  writeLogIfStill(checkout, undefined, [{ path: 'garden.json', text: JSON.stringify({ format: logFormat }) }]);
}

export function plantWriter(repository: string): void {
  if (configValue(repository, writerKey) === undefined) {
    git(repository, ['config', writerKey, randomUUID()]);
    forgetConfig(repository);
  }
}

// The garden lives in the repository itself, so its path is the main checkout's, from a bed's worktree too.
export function checkoutOf(cwd: string): Located {
  return { path: resolve(mainCheckout(cwd)) };
}

export interface Clone {
  readonly path: string;
  readonly writer: string;
}

export type Located = Pick<Clone, 'path'>;

export function requireGarden(path: string): void {
  if (refTip(path, logRef) === undefined) {
    throw noLogAt(path);
  }
}

export function openClone(cwd: string): Clone {
  const located = checkoutOf(cwd);
  requireGarden(located.path);

  return withWriter(located);
}

export function withWriter({ path }: Located): Clone {
  const writer = configValue(path, writerKey);

  if (writer === undefined) {
    throw new Error(`no writer id (${writerKey}) at ${path}; run garden.ts open first`);
  }

  return { path, writer };
}

interface Skipped {
  readonly path: string;
  readonly why: string;
}

export interface Replica {
  readonly tip: string;
  readonly events: readonly GardenEvent[];
  readonly skipped: readonly Skipped[];
}

function blobsAt(
  repository: string,
  commit: string,
): {
  readonly texts: ReadonlyMap<string, string>;
  readonly skipped: readonly Skipped[];
} {
  const listed = treeAt(repository, commit);
  const read = catFileBatch(
    repository,
    listed.filter(({ type }) => type === 'blob'),
    ({ oid }) => oid,
  );
  const texts = new Map(
    read.flatMap(([{ path }, object]) => (object.kind === 'blob' ? [[path, object.text] as const] : [])),
  );
  const missing = read.flatMap(([{ oid, path }, object]) => {
    if (object.kind === 'other') {
      throw new Error(`the log's ${path} names ${oid}, a ${object.type}, not a file`);
    }

    return object.kind === 'missing' ? [{ path, why: 'missing from the repository' }] : [];
  });
  const skipped = [
    ...listed.filter(({ type }) => type !== 'blob').map(({ type, path }) => ({ path, why: `a ${type}, not a file` })),
    ...missing,
  ];

  return { texts, skipped };
}

const gardenSchema = z.object({ format: z.int().positive() });

export function formatOf(gardenJson: string | undefined): number {
  if (gardenJson === undefined) {
    throw new Error(`${logRef} has no garden.json`);
  }

  let garden: unknown;

  try {
    garden = JSON.parse(gardenJson);
  } catch {
    throw new Error(`${logRef}:garden.json is not JSON`);
  }

  const parsed = gardenSchema.safeParse(garden);

  if (!parsed.success) {
    throw new Error(`${logRef}:garden.json names no log format`);
  }

  return parsed.data.format;
}

export function readReplica(repository: string, tip: string): Replica {
  const { texts: blobs, skipped } = blobsAt(repository, tip);
  const format = formatOf(blobs.get('garden.json'));

  if (format !== logFormat) {
    throw new Error(`${logRef} is in format ${JSON.stringify(format)}, which this version cannot read; update tometo`);
  }

  // A writer's clock is one past the highest it read, and events are never removed, so no event a writer stamped has a
  // clock past the count of the log's entries. One that does would push every later clock out of range.
  const entries = blobs.size - 1 + skipped.length;
  const parsed = [...blobs]
    .filter(([path]) => path !== 'garden.json')
    .map(([path, text]) => {
      const event = parseEvent(path, text);

      return typeof event !== 'string' && event.clock > entries
        ? { path, event: `clock ${String(event.clock)} is past the ${String(entries)} events the log holds` }
        : { path, event };
    });

  return {
    tip,
    events: parsed.flatMap(({ event }) => (typeof event === 'string' ? [] : [event])),
    skipped: [
      ...skipped,
      ...parsed.flatMap(({ path, event }) => (typeof event === 'string' ? [{ path, why: event }] : [])),
    ],
  };
}

export function noLogAt(repository: string): Error {
  return new Error(`no garden in ${repository}; run garden.ts open first`);
}

export function readLog(checkout: Located): Replica {
  const tip = refTip(checkout.path, logRef);

  if (tip === undefined) {
    throw noLogAt(checkout.path);
  }

  return readReplica(checkout.path, tip);
}

// Stryker disable next-line MuirProteusJsNumericLiteral: how many tries a writer spends is policy; the bound is tested through append's tries
const appendTries = 50;

export function machinePathTest(checkout: Located): (text: string) => boolean {
  const fold = (text: string): string => text.replaceAll(/[\\/]+/g, '/').toLowerCase();
  // Windows gives the temp folder as <home>\AppData\Local\Temp, in the home folder's 8.3 short form when its name is
  // long; that home covers every path in the temp folder too. Any other temp folder counts only when it carries the
  // home folder's name: /tmp names no user.
  const temp = fold(tmpdir());
  const tempsHome = temp.replace(/\/appdata\/local\/temp\/?$/, '');
  const userName = fold(homedir()).split('/').findLast(hasText);
  const namesUser = tempsHome !== temp || (userName !== undefined && holdsWhole(temp, userName, /[\w.-]/));
  const paths = [homedir(), ...(namesUser ? [tempsHome] : []), checkout.path]
    .map((path) => fold(path).replace(/\/$/, ''))
    .filter((path) => !/^(?:[a-z]:)?$/.test(path))
    // Git Bash writes d:/x as /d/x, WSL as /mnt/d/x and Cygwin as /cygdrive/d/x.
    .flatMap((path) => [
      path,
      ...['/', '/mnt/', '/cygdrive/'].map((prefix) => path.replace(/^([a-z]):\//, `${prefix}$1/`)),
    ]);
  return (text) => paths.some((path) => holdsWhole(fold(text), path, /[\w.-]/));
}

function refuseMachinePaths(clone: Clone, drafts: readonly EventDraft[]): void {
  const holdsMachinePath = machinePathTest(clone);
  const field = drafts
    .flatMap((draft) => Object.entries(draft))
    .find(([, value]) => typeof value === 'string' && holdsMachinePath(value))?.[0];

  if (field !== undefined) {
    throw new Error(
      `the ${field} holds a path on this machine; the queue is shared with the repository, so write paths repository-relative`,
    );
  }
}

// Appends the drafts a plan of the current log gives, planning again on the new log while another writer moves it,
// and returns the plan that landed.
export function append<T extends { readonly drafts: readonly EventDraft[] }>(
  clone: Clone,
  plan: (replica: Replica) => T,
  now: Date,
  tries = appendTries,
): T {
  for (let attempt = 1; ; attempt += 1) {
    const replica = readLog(clone);
    const planned = plan(replica);
    const { drafts } = planned;

    if (drafts.length === 0) {
      return planned;
    }

    refuseMachinePaths(clone, drafts);

    const files = stamp(drafts, maxClockOf(replica.events), now).map((event) => ({
      path: eventPath(event.uuid),
      text: JSON.stringify(event),
    }));
    const skippedBecause = files
      .map(({ path, text }) => parseEvent(path, text))
      .find((read) => typeof read === 'string');

    if (skippedBecause !== undefined) {
      throw new Error(`an event to append would be skipped by every reader: ${skippedBecause}`);
    }

    if (writeLogIfStill(clone, replica.tip, files)) {
      return planned;
    }

    if (attempt >= tries) {
      throw new Error(`${logRef} kept moving; ${String(tries)} tries to append failed`);
    }
  }
}
