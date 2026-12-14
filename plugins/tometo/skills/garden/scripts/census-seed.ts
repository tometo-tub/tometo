// The seed list: the lines of a census a seed pass queues or declines, and the rules for --source census:seed. census.ts
// prints the list; weeds.ts, weeds-decline.ts and garden.ts check adds, declines and the seed event against it.
import { byCodeUnit } from './log-fields.ts';
import type { GardenEvent } from './log.ts';
import { censusRef, pendingCensusRef, readableCensus } from './store-census.ts';
import type { Census } from './store-census.ts';

const seedFilesPerPattern = 20;
const seedDuplicateNames = 30;

/** A census hit, `path:line: text`, as its path and text; null for text of another shape. */
export function splitHit(hit: string): { readonly path: string; readonly text: string } | null {
  const match = /(.*?):\d+: (.*)/s.exec(hit);

  // Stryker disable next-line StringLiteral: a match fills both groups, so no default applies
  return match === null ? null : { path: match[1] ?? '', text: match[2] ?? '' };
}

/**
 * A line of the seed list: the weeds of `class` it asks a seed pass to queue or decline, in `paths`, with the census's
 * `hits` there in the census's order (none for a duplicate line).
 */
export interface SeedLine {
  readonly line: string;
  readonly class: string;
  readonly paths: readonly string[];
  readonly hits: readonly string[];
}

export function seedLines(census: Census): SeedLine[] {
  const files = Object.entries(census.hits).flatMap(([id, hits]) =>
    [...Map.groupBy(hits, (hit) => splitHit(hit)?.path ?? hit)]
      .sort(([a, aHits], [b, bHits]) => bHits.length - aHits.length || byCodeUnit(a, b))
      .slice(0, seedFilesPerPattern)
      .map(([path, items]) => ({
        line: `= [${id}] ${path} ${String(items.length)}`,
        class: id,
        paths: [path],
        hits: items,
      })),
  );
  const listed = Object.entries(census.duplicates)
    .sort(([a, aPaths], [b, bPaths]) => bPaths.length - aPaths.length || byCodeUnit(a, b))
    .slice(0, seedDuplicateNames)
    .map(([name, paths]) => ({
      line: `= duplicate ${name}: ${paths.join(', ')}`,
      class: 'duplicate-function',
      paths,
      hits: [],
    }));

  return [...files, ...listed];
}

/** The seed list census.ts --seed prints: its lines, how many duplicate names it left out, and the counts. */
export function seedList(census: Census): string[] {
  const lines = seedLines(census);
  const rest = Object.keys(census.duplicates).length - seedDuplicateNames;
  const counted = Object.entries(census.counts)
    .filter(([, count]) => count > 0)
    .map(([id, count]) => `${id} ${String(count)}`);

  return [
    ...lines.map((seed) => seed.line),
    ...(rest > 0 ? [`${String(rest)} more duplicate names not listed`] : []),
    `census: ${counted.length === 0 ? 'none' : counted.join(', ')}`,
  ];
}

/** The census taken of `sha` and not yet recorded, else the garden's census. */
export function censusIn(repository: string, sha: string | undefined): Census | undefined {
  return (
    (sha === undefined ? undefined : readableCensus(repository, pendingCensusRef(sha))) ??
    readableCensus(repository, censusRef)
  );
}

/** The seed list of the census taken of `sha` and not yet recorded, else of the garden's census; none without one. */
export function seedLinesIn(repository: string, sha: string | undefined): readonly SeedLine[] {
  const census = censusIn(repository, sha);

  return census === undefined ? [] : seedLines(census);
}

/** The seed lines of `weedClass` in `census`; none without a census. */
export function seedLinesOf(census: Census | undefined, weedClass: string): readonly SeedLine[] {
  return census === undefined ? [] : seedLines(census).filter((seed) => seed.class === weedClass);
}

/** The path of a weed's `--where`, its `:<line>` dropped: the form a seed line names files in. */
export function seedPath(where: string): string {
  return where.replace(/:\d+$/, '');
}

/** Whether a weed of `weedClass` at `where` (a path, with or without `:<line>`) is one the seed line asks about. */
export function onSeedLine(seed: SeedLine, weedClass: string, where: string): boolean {
  return seed.class === weedClass && seed.paths.includes(seedPath(where));
}

/** Why a weed of `weedClass` at `where` cannot take --source census:seed, or null when a line of `seeds` names it. */
export function offSeedList(seeds: readonly SeedLine[], weedClass: string, where: string): string | null {
  return seeds.some((seed) => onSeedLine(seed, weedClass, where))
    ? null
    : `no line of the seed list is ${weedClass} in ${seedPath(where)}; census:seed is for those lines alone`;
}

/** The seed lines some path of which no add of the line's class covers: not yet queued or declined in full. */
export function seedLinesLeft(seeds: readonly SeedLine[], events: readonly GardenEvent[]): readonly SeedLine[] {
  const adds = events.filter((event) => event.op === 'add');

  return seeds.filter(
    (seed) => !seed.paths.every((path) => adds.some((add) => add.class === seed.class && seedPath(add.where) === path)),
  );
}
