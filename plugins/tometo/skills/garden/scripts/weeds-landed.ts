// Whether a tended close's bed has landed its check on the base, judged by patch ids in the checkout (ADR 0003).
import { bedCommit, checkFiles } from './log.ts';
import type { TendedClose } from './log.ts';
import { git, gitSucceeds, noLazyFetch, optionalGit } from './store-git.ts';
import { censusRef, readableCensus } from './store-census.ts';

export type BaseLabel = 'no label' | 'not on the base' | 'base unknown';

// A commit a partial clone lacks labels the check base unknown, rather than being fetched.
const reads = noLazyFetch;

interface Landing {
  readonly cwd: string;
  readonly where: string;
  readonly fork: string;
  readonly base: string;
  readonly tip: string;
}

function bedChangeMissingFromBase({ cwd, where, fork, base, tip }: Landing): boolean {
  const diffOptions = ['-U0', '--no-color', '--no-ext-diff', '--no-textconv'];
  const checkPath = ['--', `:(top,literal)${where}`];
  // patch-id prints `<patch id> <commit>` for each commit's diff it reads, and nothing for no diff.
  const patchIdsOf = (diffs: string): readonly string[] =>
    // Stryker disable next-line Regex: a line holds two words, so only its first has a space after it, with ^ or without; and with (?! ) every patch id loses its last character alike, which changes no comparison of one with another
    git(cwd, ['patch-id'], { ...reads, input: diffs }).match(/^\S+(?= )/gm) ?? [];
  const [bedChange] = patchIdsOf(git(cwd, ['diff-tree', '-p', ...diffOptions, fork, tip, ...checkPath], reads));

  if (bedChange === undefined) {
    return false;
  }

  const patchIdsIn = (range: string): readonly string[] => {
    const commits = git(cwd, ['rev-list', '--no-merges', range, ...checkPath], reads);

    return patchIdsOf(
      git(cwd, ['diff-tree', '--stdin', '-p', '--root', ...diffOptions, ...checkPath], {
        ...reads,
        input: `${commits}\n`,
      }),
    );
  };
  const onBase = new Set(patchIdsIn(`${fork}..${base}`));

  return !onBase.has(bedChange) && !patchIdsIn(`${fork}..${tip}`).every((id) => onBase.has(id));
}

function checkOffBase(cwd: string, base: string | undefined, tended: TendedClose): BaseLabel {
  if (base === undefined) {
    return 'base unknown';
  }

  const tip = bedCommit(tended.by);
  const fork = optionalGit(cwd, ['merge-base', tip, base], reads);

  if (fork === undefined) {
    return 'base unknown';
  }

  return checkFiles(tended).some((where) => checkFileOffBase({ cwd, where, fork, base, tip }))
    ? 'not on the base'
    : 'no label';
}

function checkFileOffBase(landing: Landing): boolean {
  const { cwd, where, fork, base, tip } = landing;
  const hasCheck = (commit: string): boolean => gitSucceeds(cwd, ['cat-file', '-e', `${commit}:${where}`], reads);

  if (!hasCheck(tip)) {
    return false;
  }

  if (!hasCheck(base)) {
    return true;
  }

  return hasCheck(fork) && bedChangeMissingFromBase(landing);
}

export function offBaseIn(cwd: string, site: string, census: string | undefined): (tended: TendedClose) => BaseLabel {
  const labelByBedAndCheck = new Map<string, BaseLabel>();
  let base: { readonly value: string | undefined } | undefined;

  return (tended) => {
    base ??= { value: census ?? readableCensus(site, censusRef)?.sha };
    const key = `${tended.by}\0${tended.check}`;
    const offBase = labelByBedAndCheck.get(key) ?? checkOffBase(cwd, base.value, tended);
    labelByBedAndCheck.set(key, offBase);

    return offBase;
  };
}
