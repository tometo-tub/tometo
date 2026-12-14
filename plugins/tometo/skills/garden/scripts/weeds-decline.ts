// Which seed lines `weeds.ts decline` may leave out of the queue. A seed line of a census pattern is declined by its
// class and path, after `weeds lines` printed its class; a duplicate-function copy is declined one file at a time, on
// words the repository wrote down.
import { createHash } from 'node:crypto';
import { offSeedList, seedLinesOf } from './census-seed.ts';
import { placeOf } from './log-fields.ts';
import { noLazyFetch, optionalGit } from './store-git.ts';
import type { Census } from './store-census.ts';

/** A decline's values, under the names of the decline event it records; `note` is its --reason. */
export interface Decline {
  readonly class: string;
  /** The one file declined; without it, every seed line of the class not yet queued or declined. */
  readonly where: string | undefined;
  readonly note: string;
  /** The record `--in` names, which holds the words that keep a duplicate-function copy. */
  readonly record: string | undefined;
  /** The token `weeds lines` printed for a census pattern's class. */
  readonly read: string | undefined;
}

const strayIn = '--in goes with --class duplicate-function --where <path> only';

/** Why the decline's flags cannot go together, which needs no repository, or null. */
export function declineUsageProblem({ class: weedClass, where, record, read }: Decline): string | null {
  if (weedClass !== 'duplicate-function') {
    return record === undefined ? null : strayIn;
  }

  if (where === undefined) {
    return record === undefined
      ? 'decline duplicate-function one file at a time, --where <path>, on the words that keep that copy'
      : strayIn;
  }

  return read === undefined ? null : '--read goes with a class other than duplicate-function only';
}

/** What `weeds lines` prints for a census pattern's class: each of its seed lines with its hits, then the token. */
export function seedLinesRead(
  census: Census,
  weedClass: string,
): { readonly lines: readonly string[]; readonly token: string } {
  const lines = seedLinesOf(census, weedClass).flatMap((seed) => [seed.line, ...seed.hits]);
  const token = createHash('sha256')
    .update(JSON.stringify([census.sha, ...lines]))
    .digest('hex')
    .slice(0, 12);

  return { lines, token };
}

export function noSeedLine(weedClass: string): string {
  return `no line of the seed list is ${weedClass}; census:seed is for those lines alone`;
}

/** Why `census` keeps the decline from being recorded, or null. */
export function declineRefusal(checkout: string, census: Census | undefined, decline: Decline): string | null {
  const { class: weedClass, where, record, note: reason, read } = decline;

  if (census === undefined) {
    return where === undefined ? noSeedLine(weedClass) : offSeedList([], weedClass, where);
  }

  const seeds = seedLinesOf(census, weedClass);

  if (where === undefined) {
    return seeds.length === 0 ? noSeedLine(weedClass) : unreadRefusal(census, weedClass, read);
  }

  const offList = offSeedList(seeds, weedClass, where);

  if (offList !== null) {
    return offList;
  }

  return weedClass === 'duplicate-function'
    ? unquotedReason(checkout, census.sha, reason, record ?? placeOf(where))
    : unreadRefusal(census, weedClass, read);
}

// A pattern's seed lines are declined only after `weeds lines` printed them, which --read proves.
function unreadRefusal(census: Census, weedClass: string, read: string | undefined): string | null {
  const command = `weeds lines --class ${weedClass} --census ${census.sha}`;

  if (read === undefined) {
    return `run ${command}, read every line it prints, and pass the token on its last line as --read`;
  }

  return read === seedLinesRead(census, weedClass).token
    ? null
    : `--read ${read} is not the token ${command} prints; run it again and read every line it prints`;
}

// Text with each line's comment marker dropped and its whitespace run together, so a comment quoted on one line
// matches however it wraps.
function asProse(text: string): string {
  return text
    .replace(/^[ \t]*(?:\/\/+|\/\*+|\*+\/?|#+)/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// A duplicate copy stays only on words the repository wrote down, so the reason must be those words.
function unquotedReason(checkout: string, sha: string, reason: string, path: string): string | null {
  const text = optionalGit(checkout, ['show', `${sha}:${path}`], noLazyFetch);
  const quote = asProse(reason);

  return text !== undefined && quote.split(' ').length >= 2 && holdsWholeWords(asProse(text), quote)
    ? null
    : `--reason must quote the words that keep this copy, as ${path} holds them at the census's commit`;
}

const wordCharacter = /[\p{L}\p{N}_]/u;

function holdsWholeWords(prose: string, quote: string): boolean {
  // Stryker disable next-line MuirProteusJsNumericLiteral: a quote found again one character on is one character repeated, and a quote of two words holds a space, so +2 finds the same matches
  for (let at = prose.indexOf(quote); at !== -1; at = prose.indexOf(quote, at + 1)) {
    const before = prose.charAt(at - 1);
    const after = prose.charAt(at + quote.length);

    if (!wordCharacter.test(before) && !wordCharacter.test(after)) {
      return true;
    }
  }

  return false;
}
