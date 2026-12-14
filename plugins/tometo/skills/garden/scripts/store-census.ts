// The census refs: the census the garden holds (refs/tometo/census), the census a run took and left pending
// (refs/tometo-local/pending/<sha>), and which of them, or of origin's, the garden keeps.
import { z } from 'zod';
import { localNamespace, sharedNamespace } from './garden-names.ts';
import { escapeUnprintable, isStampedTime, objectIdPattern, unprintablePattern } from './log-fields.ts';
import { isRecord } from './log-fields.ts';
import {
  catFileBatch,
  git,
  gitSucceeds,
  isKnownAncestor,
  moveRefIfStill,
  objectIds,
  optionalGit,
  refsUnder,
} from './store-git.ts';
import { commitStream, lostToAnotherWriter } from './store-log.ts';
import type { Located, LostToAnotherWriter, Clone } from './store-log.ts';

export const censusRef = `${sharedNamespace}census`;

export function leaseOnFetchedCensus(fetched: string | undefined): string {
  return `--force-with-lease=${censusRef}:${fetched ?? ''}`;
}

export function pendingCensusRef(sha: string): string {
  return `${localNamespace}pending/${sha}`;
}

export interface Census {
  readonly rev: string;
  readonly sha: string;
  readonly takenAt: string;
  readonly counts: Readonly<Record<string, number>>;
  readonly hits: Readonly<Record<string, readonly string[]>>;
  readonly duplicates: Readonly<Record<string, readonly string[]>>;
}

// A record parsed as its entries: z.record drops a "__proto__" key, and a duplicated function can have that name.
function recordOf<TValue>(
  value: z.ZodType<TValue>,
  key: z.ZodType<string> = z.string(),
): z.ZodType<Readonly<Record<string, TValue>>> {
  return z
    .preprocess((input) => (isRecord(input) ? Object.entries(input) : null), z.array(z.tuple([key, value])))
    .transform((entries) => Object.fromEntries(entries));
}

// A duplicate's name and paths are printed and become lines of a cat-file batch, so a census from origin holding a line
// break or control character in one is no census these scripts wrote.
const printable = z.string().refine((text) => !unprintablePattern.test(text));

const censusSchema = z
  .object({
    rev: z.string(),
    sha: z.string().regex(objectIdPattern),
    takenAt: z.string().refine(isStampedTime),
    counts: recordOf(z.int().nonnegative()),
    hits: recordOf(z.array(z.string())),
    duplicates: recordOf(z.array(printable), printable),
  })
  .refine(({ counts, hits }) => Object.keys(counts).every((id) => Object.hasOwn(hits, id)));

export function parseCensus(json: unknown): Census | null {
  const parsed = censusSchema.safeParse(json);

  return parsed.success ? parsed.data : null;
}

export interface StoredCensus {
  readonly census: Census;
  readonly text: string;
  readonly patterns: string | undefined;
}

export function writePendingCensus(checkout: Located, sha: string, text: string, patterns?: string): void {
  const files = [
    { path: 'census.json', text },
    ...(patterns === undefined ? [] : [{ path: 'patterns.json', text: patterns }]),
  ];
  git(checkout.path, ['fast-import', '--quiet', '--done', '--force', '--date-format=rfc2822'], {
    input: commitStream(checkout, pendingCensusRef(sha), 'garden: census\n', files),
  });
}

export type ReadCensus =
  { readonly kind: 'none' } | { readonly kind: 'not a census' } | ({ readonly kind: 'census' } & StoredCensus);

export function readCensusAt(repository: string, ref: string): ReadCensus {
  const [text, patterns] = catFileBatch(repository, [`${ref}:census.json`, `${ref}:patterns.json`], (name) => name).map(
    ([, object]) => (object.kind === 'blob' ? object.text : undefined),
  );

  if (text === undefined) {
    return { kind: 'none' };
  }

  try {
    const census = parseCensus(JSON.parse(text));

    return census === null ? { kind: 'not a census' } : { kind: 'census', census, text, patterns };
  } catch {
    return { kind: 'not a census' };
  }
}

export function readableCensus(repository: string, ref: string): Census | undefined {
  const read = readCensusAt(repository, ref);

  return read.kind === 'census' ? read.census : undefined;
}

export interface Recorded {
  readonly local: string | undefined;
  readonly sha: string | undefined;
}

export function holdsCensusCovering(checkout: Located, pendingSha: string): boolean {
  const [pending, local] = objectIds(checkout.path, [pendingCensusRef(pendingSha), censusRef]);

  return pending !== undefined || covers(checkout, censusAt(checkout, local), pendingSha);
}

function censusAt(checkout: Pick<Clone, 'path'>, local: string | undefined): Census | undefined {
  return local === undefined ? undefined : readableCensus(checkout.path, local);
}

function covers(checkout: Located, held: Census | undefined, pendingSha: string): boolean {
  return held !== undefined && isKnownAncestor(checkout.path, pendingSha, held.sha);
}

function recordPendingCensus(checkout: Located, pendingSha: string): Recorded | LostToAnotherWriter {
  const [pending, local] = objectIds(checkout.path, [pendingCensusRef(pendingSha), censusRef]);
  const held = censusAt(checkout, local);

  if (pending === undefined || covers(checkout, held, pendingSha)) {
    return { local, sha: held?.sha };
  }

  return moveRefIfStill(checkout.path, censusRef, pending, local)
    ? { local: pending, sha: pendingSha }
    : lostToAnotherWriter;
}

function localCensusIsNewer(checkout: Located, local: string | undefined, theirs: Census): boolean {
  const mine = censusAt(checkout, local);

  return mine !== undefined && mine.sha !== theirs.sha && isKnownAncestor(checkout.path, theirs.sha, mine.sha);
}

export interface CensusTips {
  readonly local: string | undefined;
  readonly shared: string | undefined;
}

interface Settled {
  readonly local: string | undefined;
  readonly ignored: boolean;
}

export function settleCensus(
  checkout: Located,
  tips: CensusTips,
  pendingSha: string | undefined,
): (Settled & { readonly recorded: Recorded | undefined }) | LostToAnotherWriter {
  const adopted = adoptSharedCensus(checkout, tips);

  if (adopted === lostToAnotherWriter) {
    return adopted;
  }

  if (pendingSha === undefined) {
    return { ...adopted, recorded: undefined };
  }

  const recorded = recordPendingCensus(checkout, pendingSha);

  return recorded === lostToAnotherWriter ? recorded : { ...adopted, local: recorded.local, recorded };
}

function adoptSharedCensus(checkout: Located, { local, shared }: CensusTips): Settled | LostToAnotherWriter {
  if (shared === undefined || shared === local) {
    return { local, ignored: false };
  }

  const theirs = readableCensus(checkout.path, shared);

  if (theirs === undefined) {
    return { local, ignored: true };
  }

  if (localCensusIsNewer(checkout, local, theirs)) {
    return { local, ignored: false };
  }

  return moveRefIfStill(checkout.path, censusRef, shared, local)
    ? { local: shared, ignored: false }
    : lostToAnotherWriter;
}

export function finishPendingCensus(
  checkout: Located,
  pendingSha: string,
  triedRecord: Recorded | undefined,
): LostToAnotherWriter | undefined {
  const recorded = triedRecord ?? recordPendingCensus(checkout, pendingSha);

  if (recorded === lostToAnotherWriter) {
    return recorded;
  }

  const pendingPrefix = pendingCensusRef('');
  // Stryker disable next-line ArrayDeclaration: with no prefix git lists every ref, and a ref outside the pending ones leaves a commit id or an ancestor of the census after the prefix's length only by a name made for it
  const deletes = [...refsUnder(checkout.path, [pendingPrefix])].filter(([name]) => {
    const sha = name.slice(pendingPrefix.length);

    return sha === pendingSha || (recorded.sha !== undefined && isKnownAncestor(checkout.path, sha, recorded.sha));
  });

  if (deletes.length > 0) {
    gitSucceeds(checkout.path, ['update-ref', '--stdin'], {
      input: deletes.map(([name, oid]) => `delete ${name} ${oid}\n`).join(''),
    });
  }

  return undefined;
}

export type LocalCensus = 'to push' | 'unreadable' | { readonly keptLocal: string };

export function localCensusOf(checkout: Located, ref: string): LocalCensus {
  const sha = readableCensus(checkout.path, ref)?.sha;

  if (sha === undefined) {
    return 'unreadable';
  }

  const holders = optionalGit(
    checkout.path,
    ['for-each-ref', '--count=1', '--format=%(refname)', `--contains=${sha}`, 'refs/remotes/origin/'],
    { readsOnly: true },
  );

  return holders === undefined || holders === '' ? { keptLocal: sha } : 'to push';
}

function localCensusNotes(localCensus: LocalCensus | undefined): readonly string[] {
  if (localCensus === undefined || localCensus === 'to push') {
    return [];
  }

  if (localCensus === 'unreadable') {
    return [
      `the garden's ${censusRef} is not a census, so it stays local; delete it (git update-ref -d ${censusRef}), and the next tick records a new one`,
    ];
  }

  return [
    `the census of ${escapeUnprintable(localCensus.keptLocal)} stays local: no branch fetched from origin holds that commit`,
  ];
}

// What a sync notes of the census: a shared census it left out, then a newer local census it could not push.
export function censusNotes(ignored: boolean, localCensus: LocalCensus | undefined): readonly string[] {
  return [
    ...(ignored
      ? [`the shared ${censusRef} on origin is not a census; it was left out, and the next census replaces it`]
      : []),
    ...localCensusNotes(localCensus),
  ];
}
