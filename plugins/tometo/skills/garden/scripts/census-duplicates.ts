// What a source line defines, as the census counts duplicate functions, and the census duplicate name a weed's line
// defines. census.ts takes the census with these; weeds.ts records a weed's name and weeds-baselined.ts checks a close
// with them.
import { seedPath } from './census-seed.ts';
import { catFileBatch, linesOf } from './store-git.ts';

// A const holding a parenthesised expression (`const x = (a + b)`) also counts; a parser would not.
const definition =
  /^\u{FEFF}?(?:export\s+)?(?:(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|function[\s(]|[A-Za-z_$][\w$]*\s*=>))/u;
// git grep takes POSIX extended regex, which has no \s or (?:), so it prefilters and `definition` names the match.
// The prefilter alone keeps the definitions at the start of a line, the module's own: a hit's text is trimmed.
export const definitionPrefilter =
  // Stryker disable next-line StringLiteral: past its start, the prefilter only narrows what git returns, and the definition regex decides every match; they differ only on non-ASCII whitespace such as a no-break space, which no rule depends on
  '^(\u{FEFF})?(export[[:space:]]+)?((async[[:space:]]+)?function[[:space:]]+[A-Za-z_$]|const[[:space:]]+[A-Za-z_$][A-Za-z0-9_$]*[[:space:]]*(:[^=]+)?=)';

/** The function a source line defines at the start of the line, as the census counts definitions; none otherwise. */
export function definedName(line: string): string | undefined {
  const match = definition.exec(line);

  return match?.[1] ?? match?.[2];
}

type Duplicates = readonly (readonly [string, readonly string[]])[];

/** The census duplicate name of `where`'s file that the line `where` numbers defines in `lines`, if any. */
export function nameOnLine(
  duplicates: Duplicates,
  where: string,
  lines: readonly string[] | undefined,
): string | undefined {
  const path = seedPath(where);
  // 0 for a weed queued by path, whose line index -1 holds nothing.
  const line = Number(where.slice(path.length + 1));
  // Stryker disable next-line StringLiteral: a missing line defines nothing, and neither default is a definition
  const name = definedName(lines?.[line - 1] ?? '');

  return duplicates.some(([duplicate, paths]) => duplicate === name && paths.includes(path)) ? name : undefined;
}

/** Each item with the census duplicate name that the line its `where` numbers defines at `revision`, if any. */
export function namesOnLines<T extends { readonly where: string }>(
  repository: string,
  revision: string,
  duplicates: Duplicates,
  items: readonly T[],
): readonly (readonly [T, string | undefined])[] {
  return catFileBatch(repository, items, (item) => `${revision}:${seedPath(item.where)}`).map(
    ([item, object]) => [item, nameOnLine(duplicates, item.where, linesOf(object))] as const,
  );
}
