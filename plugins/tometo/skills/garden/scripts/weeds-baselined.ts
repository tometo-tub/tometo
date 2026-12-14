// What a tended close-class may leave open under --baselined: a weed whose copy stays in the check's baseline. It
// refuses a weed no --check file names, a baselined duplicate-function weed whose copies the bed all renamed or
// removed, and a held one whose file a --check file names and still defines one of its names that another file of
// the name's group defines too.
import { censusIn, definedName, seedPath } from './census.ts';
import { bedCommit } from './log.ts';
import type { Garden, OpenWeed } from './log.ts';
import { catFileBatch, noLazyFetch, optionalGit } from './store-git.ts';
import type { BatchObject } from './store-git.ts';
import type { Clone } from './store-log.ts';

export interface BaselinedTarget {
  readonly class: string;
  readonly baselined?: readonly string[];
}

/** A refused `--baselined` list: the close records nothing and prints `line`. */
export interface BaselineRefusal {
  readonly said: 'refused';
  readonly line: string;
  readonly drafts: readonly [];
}

/** The close's check files as the tended bed commit holds them: the first it does not hold, else their texts. */
export function checksAtBed(clone: Clone, by: string, checks: readonly string[]): string | readonly string[] {
  const commit = bedCommit(by);
  const objects = catFileBatch(clone.path, checks, (path) => `${commit}:${path}`);
  // Stryker disable next-line ArrayDeclaration: the texts are returned only when every check file is a blob
  const texts = objects.flatMap(([, object]) => (object.kind === 'blob' ? [object.text] : []));

  return objects.find(([, object]) => object.kind !== 'blob')?.[0] ?? texts;
}

function refused(line: string): BaselineRefusal {
  return { said: 'refused', line, drafts: [] };
}

/** The first refusal of the class's open weeds, baselined or held, given the texts of the check files at `by`. */
export function baselineRefusal(
  clone: Clone,
  by: string,
  garden: Garden,
  target: BaselinedTarget,
  checkTexts: readonly string[],
): BaselineRefusal | undefined {
  const ofClass = garden.open.filter((weed) => weed.class === target.class);
  const isBaselined = (weed: OpenWeed): boolean => target.baselined?.includes(weed.id) === true;
  const inCheck = (weed: OpenWeed): boolean => checkTexts.some((text) => text.includes(seedPath(weed.where)));
  const outsideChecks = ofClass.find((weed) => isBaselined(weed) && !inCheck(weed));

  if (outsideChecks !== undefined) {
    return refused(
      `${outsideChecks.id} is in no baseline: no --check file at ${by} names ${seedPath(outsideChecks.where)}`,
    );
  }

  if (target.class !== 'duplicate-function') {
    return undefined;
  }

  // Every baselined weed is in a check by now, so the weeds in checks are all a copy can be refused for.
  const withCopies = copies(clone, by, ofClass.filter(inCheck));
  const gone = withCopies.find((weed) => isBaselined(weed) && weed.names.length > 0 && weed.kept.length === 0);

  if (gone !== undefined) {
    return refused(
      `${gone.id} has no copy at ${by}: ${seedPath(gone.where)} no longer defines ${gone.names.join(', ')}`,
    );
  }

  const keepsCopy = withCopies.find((weed) => !isBaselined(weed) && weed.shared.length > 0);

  return keepsCopy === undefined
    ? undefined
    : refused(
        `${keepsCopy.id} keeps a copy at ${by}: ${seedPath(keepsCopy.where)} still defines ${keepsCopy.shared.join(', ')}, and a --check file names it`,
      );
}

function definitionsAt(
  clone: Clone,
  revision: string,
  paths: readonly string[],
): ReadonlyMap<string, ReadonlySet<string | undefined>> {
  return new Map(
    catFileBatch(clone.path, paths, (path) => `${revision}:${path}`).map(([path, object]) => [
      path,
      new Set(linesOf(object).map(definedName)),
    ]),
  );
}

function linesAt(clone: Clone, revision: string, weeds: readonly OpenWeed[]): ReadonlyMap<string, readonly string[]> {
  return new Map(
    catFileBatch(clone.path, weeds, (weed) => `${revision}:${seedPath(weed.where)}`).map(([weed, object]) => [
      weed.id,
      linesOf(object),
    ]),
  );
}

function linesOf(object: BatchObject): readonly string[] {
  // Stryker disable next-line ArrayDeclaration: a file the revision does not hold defines nothing, as no line does
  return object.kind === 'blob' ? object.text.split('\n') : [];
}

/**
 * Each weed's names, those of them its file at the bed still defines (`kept`), and those of these another file of the
 * name's census group also defines there (`shared`, still a duplicate): the census's duplicate names in its file, or
 * the one of them its line defines where the bed forked from the checkout's HEAD.
 * shortcut: a line numbered on a revision older than the fork can miss its name and fall back to every name of the
 * file; record the name when the weed is added if that proves too loose.
 */
function copies(
  clone: Clone,
  by: string,
  weeds: readonly OpenWeed[],
): readonly (OpenWeed & {
  readonly names: readonly string[];
  readonly kept: readonly string[];
  readonly shared: readonly string[];
})[] {
  const tip = bedCommit(by);
  const mergeBase = optionalGit(clone.path, ['merge-base', 'HEAD', tip], noLazyFetch);
  // Stryker disable next-line StringLiteral: a bed forks from the checkout's history, so merge-base fails only in a broken clone, where HEAD and the index an empty revision reads serve alike
  const fork = mergeBase ?? 'HEAD';
  const duplicates = Object.entries(censusIn(clone.path, undefined)?.duplicates ?? {});
  const before = linesAt(clone, fork, weeds);
  const after = linesAt(clone, tip, weeds);

  const found = weeds.map((weed) => {
    const path = seedPath(weed.where);
    const candidates = duplicates.filter(([, paths]) => paths.includes(path)).map(([name]) => name);
    // 0 for a weed queued by path, whose line index -1 holds nothing.
    const line = Number(weed.where.slice(path.length + 1));
    // Stryker disable next-line StringLiteral: a missing line defines nothing, and neither default is a definition
    const onLine = definedName(before.get(weed.id)?.[line - 1] ?? '');
    const names = onLine !== undefined && candidates.includes(onLine) ? [onLine] : candidates;
    const defined = new Set(after.get(weed.id)?.map(definedName));

    return { ...weed, path, names, kept: names.filter((name) => defined.has(name)) };
  });
  const others = ({ path, kept }: (typeof found)[number]): readonly (readonly [string, string])[] =>
    duplicates
      .filter(([name]) => kept.includes(name))
      .flatMap(([name, paths]) => paths.filter((other) => other !== path).map((other) => [name, other] as const));
  const atTip = definitionsAt(clone, tip, [...new Set(found.flatMap(others).map(([, other]) => other))]);

  return found.map((weed) => ({
    ...weed,
    shared: [
      ...new Set(
        others(weed)
          .filter(([name, other]) => atTip.get(other)?.has(name) === true)
          .map(([name]) => name),
      ),
    ],
  }));
}
