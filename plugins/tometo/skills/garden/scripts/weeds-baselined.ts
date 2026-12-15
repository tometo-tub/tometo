// What a tended close-class may leave open under --baselined: a weed whose copy stays in the check's baseline. It
// refuses a weed no --check file names, a baselined duplicate-function weed whose copies the bed all renamed or
// removed, a held one whose file a --check file names and still defines one of its names that another file of the
// name's group defines too, a baselined id that is no open weed of the class, and a list of every open weed.
import { definedName, namesOnLines } from './census-duplicates.ts';
import { censusIn } from './census-seed.ts';
import { placeOf } from './log-fields.ts';
import { bedCommit } from './log.ts';
import type { Garden, OpenWeed, TendedTarget } from './log.ts';
import { catFileBatch, linesOf, noLazyFetch, optionalGit } from './store-git.ts';
import type { Clone } from './store-log.ts';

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

const pathCharacter = /[\w./-]/;
// What a path may follow inside one path token: nothing, `./` and `../` segments, or the folders of an absolute path
// from `/`. A named folder before it (`lib/src/a.ts`), or a longer name (`/repo/xsrc/a.ts`), makes it another file's.
const pathLead = /^(?:\/(?:[\w.-]*\/)*|(?:\.\.?\/)*)$/;

/** Whether text names path whole: as a path token, or its end after a lead pathLead allows. */
function namesPath(text: string, path: string): boolean {
  for (let at = text.indexOf(path); at !== -1; at = text.indexOf(path, at + 1)) {
    const before = text.slice(0, at);
    const lead = before.slice(before.search(/[\w./-]*$/));

    if (pathLead.test(lead) && !pathCharacter.test(text.charAt(at + path.length))) {
      return true;
    }
  }

  return false;
}

function refused(line: string): BaselineRefusal {
  return { said: 'refused', line, drafts: [] };
}

/**
 * The first refusal of the tended close's `--baselined` list, given the texts of the check files at `by`: a baselined
 * weed no check names, then for duplicate-function a copy refused, then a baselined id that is no open weed of the
 * class, then a list that leaves the close nothing to close.
 */
export function baselineRefusal(
  clone: Clone,
  by: string,
  garden: Garden,
  target: TendedTarget,
  checkTexts: readonly string[],
): BaselineRefusal | undefined {
  const ofClass = garden.open.filter((weed) => weed.class === target.class);
  const isBaselined = (weed: OpenWeed): boolean => target.baselined.includes(weed.id);
  const inCheck = (weed: OpenWeed): boolean => checkTexts.some((text) => namesPath(text, placeOf(weed.where)));
  const outsideChecks = ofClass.find((weed) => isBaselined(weed) && !inCheck(weed));

  if (outsideChecks !== undefined) {
    return refused(
      `${outsideChecks.id} is in no baseline: no --check file at ${by} names ${placeOf(outsideChecks.where)}`,
    );
  }

  // Every baselined weed is in a check by now, so the weeds in checks are all a copy can be refused for.
  const copyRefusal =
    target.class === 'duplicate-function' ? copiesRefusal(clone, by, ofClass.filter(inCheck), isBaselined) : undefined;

  if (copyRefusal !== undefined) {
    return copyRefusal;
  }

  const notOpen = target.baselined.find((id) => !ofClass.some((weed) => weed.id === id));

  if (notOpen !== undefined) {
    return refused(`${notOpen} is no open weed of ${target.class}`);
  }

  return target.baselined.length > 0 && ofClass.every(isBaselined)
    ? refused(`every open weed of ${target.class} is baselined; the check holds none of them`)
    : undefined;
}

/** A baselined duplicate-function weed with no copy left at `by`, else a held one that keeps a shared copy. */
function copiesRefusal(
  clone: Clone,
  by: string,
  weeds: readonly OpenWeed[],
  isBaselined: (weed: OpenWeed) => boolean,
): BaselineRefusal | undefined {
  const withCopies = copies(clone, by, weeds);
  const gone = withCopies.find((weed) => isBaselined(weed) && weed.names.length > 0 && weed.kept.length === 0);

  if (gone !== undefined) {
    return refused(
      `${gone.id} has no copy at ${by}: ${placeOf(gone.where)} no longer defines ${gone.names.join(', ')}`,
    );
  }

  const keepsCopy = withCopies.find((weed) => !isBaselined(weed) && weed.shared.length > 0);

  return keepsCopy === undefined
    ? undefined
    : refused(
        `${keepsCopy.id} keeps a copy at ${by}: ${placeOf(keepsCopy.where)} still defines ${keepsCopy.shared.join(', ')}, and a --check file names it`,
      );
}

/** The names each file defines at `revision`, as the census counts definitions; none for a file it does not hold. */
function namesDefinedAt(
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

/**
 * Each weed's names, those of them its file at the bed still defines (`kept`), and those of these another file of the
 * name's census group also defines there (`shared`, still a duplicate): the name its add recorded, which that add
 * checked against the census of its day, else the one of the census's duplicate names in its file that its line
 * defines where the bed forked from the checkout's HEAD, else all of them.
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
  const atFork = new Map(namesOnLines(clone.path, fork, duplicates, weeds).map(([weed, name]) => [weed.id, name]));
  const own = namesDefinedAt(clone, tip, [...new Set(weeds.map((weed) => placeOf(weed.where)))]);

  const found = weeds.map((weed) => {
    const path = placeOf(weed.where);
    const candidates = duplicates.filter(([, paths]) => paths.includes(path)).map(([name]) => name);
    const name = weed.name ?? atFork.get(weed.id);
    const names = name === undefined ? candidates : [name];
    const defined = own.get(path);

    return { ...weed, path, names, kept: names.filter((name) => defined?.has(name) === true) };
  });
  const others = ({ path, kept }: (typeof found)[number]): readonly (readonly [string, string])[] =>
    duplicates
      .filter(([name]) => kept.includes(name))
      .flatMap(([name, paths]) => paths.filter((other) => other !== path).map((other) => [name, other] as const));
  const atTip = namesDefinedAt(clone, tip, [...new Set(found.flatMap(others).map(([, other]) => other))]);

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
