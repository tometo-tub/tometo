#!/usr/bin/env node
// Counts census-pattern hits in the tracked files of one git revision and reports what changed since the last census.
// It reads the revision with `git grep`, so it never checks anything out and works in a clone with no working tree.
// Usage, from the repository's checkout once garden.ts open has started the garden:
//   node census.ts --rev <rev> [--seed]
//     Prints `repository pattern <id>: <regex>[ in <path>, ...]` per pattern the repository adds or overrides, then a
//     table of counts with the change since the garden's census (refs/tometo/census), then the new hits, then
//     `+ duplicate <name>: new <path>, ...[; already <path>, ...]` per name newly defined in another file, then, with
//     --seed, the seed list (`= ` lines) and `census: <id> <count>, ...` (or `census: none`), then one JSON summary
//     line: sha, previousSha (null when there is no census or this checkout lacks its commit), behind (the census's
//     commit descends from sha), commits (non-merge commits from previousSha to sha, or null), grew, newHits and
//     newDuplicates. When the new census differs from the garden's in more than the time taken, it is written to
//     refs/tometo-local/pending/<sha>, named by the commit rev-parse gives, with the repository's extra patterns;
//     garden.ts sync --census <sha> records it. A patterns change that changes no count or hit
//     writes nothing: the next census at a new commit carries it.
//     Exit 0 on success, 2 on a usage or git error, no garden, or a garden census that is not a census.
// Patterns: patterns.json beside this script, extended or overridden (same id) by the checkout's .tometo/patterns.json,
// or, when the checkout has none, by the patterns the garden's census carries. A pattern without paths searches sourceGlobs.
// A file whose path holds a line break, control character or bidirectional control is left out of hits and duplicates.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { isMainModule, processIo, runAsyncCommand } from './cli.ts';
import bundledPatterns from './patterns.json' with { type: 'json' };
import type { Io } from './cli.ts';
import { definedName, definitionPrefilter } from './census-duplicates.ts';
import { seedList, splitHit } from './census-seed.ts';
import { byCodeUnit, classPattern, escapeUnprintable, firstReason, unprintablePattern } from './log-fields.ts';
import { gitAsync, gitEnv, inRun, noLazyFetch, runGit, runGitAsync } from './store-git.ts';
import { openClone } from './store-log.ts';
import type { Clone } from './store-log.ts';
import { censusRef, readCensusAt, writePendingCensus } from './store-census.ts';
import type { Census, StoredCensus } from './store-census.ts';

// An env in this file is the store's git environment for the run (gitEnv), which drops what would point git at another
// repository.
type Env = Readonly<NodeJS.ProcessEnv>;

export interface Pattern {
  readonly id: string;
  readonly regex: string;
  readonly paths: readonly string[];
  readonly note: string;
}

export interface PatternSet {
  readonly exclude: readonly string[];
  readonly patterns: readonly Pattern[];
}

export interface PatternDelta {
  readonly id: string;
  readonly before: number | null;
  readonly after: number;
  readonly added: readonly string[];
}

// Hits are capped per pattern; counts stay exact, and a delta over a capped list can miss new hits.
const hitCap = 1000;

// The files duplicate functions are looked for in, and those a pattern without paths searches.
const sourceGlobs = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].map((extension) => `**/*.${extension}`);

function patternSetSchema(source: string): z.ZodType<PatternSet> {
  const entryFault = (
    fault: string,
  ): { readonly error: (issue: { readonly path?: readonly PropertyKey[] | undefined }) => string } => ({
    error: (issue) => `${source}: patterns[${String(issue.path?.[1])}]${fault}`,
  });
  const notStrings = { error: `${source}: "exclude" must be an array of strings` };
  const id = entryFault('.id must be a kebab-case string');
  const regex = entryFault('.regex must be a non-empty string');
  const paths = entryFault('.paths must be an array of strings');

  return z
    .object(
      {
        patterns: z
          .array(z.unknown(), { error: `${source}: "patterns" must be an array` })
          .nullish()
          .transform((patterns) => patterns ?? []),
        exclude: z.array(z.string(notStrings), notStrings).default([]),
      },
      { error: `${source}: expected an object with "patterns"` },
    )
    .pipe(
      z.object({
        exclude: z.array(z.string()),
        patterns: z.array(
          z.object(
            {
              id: z.string(id).regex(classPattern, id),
              regex: z.string(regex).min(1, regex),
              paths: z.array(z.string(paths), paths).default([]),
              note: z.string().catch(''),
            },
            entryFault(' must be an object'),
          ),
        ),
      }),
    );
}

export function parsePatternSet(json: unknown, source: string): PatternSet {
  const parsed = patternSetSchema(source).safeParse(json);

  if (!parsed.success) {
    throw new Error(firstReason(parsed.error));
  }

  return parsed.data;
}

export function mergePatternSets(base: PatternSet, extra: PatternSet | null): PatternSet {
  if (extra === null) {
    return base;
  }

  // A Map keeps the first place of an id and the last pattern given for it.
  const byId = new Map([...base.patterns, ...extra.patterns].map((pattern) => [pattern.id, pattern]));

  return { exclude: [...new Set([...base.exclude, ...extra.exclude])], patterns: [...byId.values()] };
}

interface PatternsFile {
  readonly text: string;
  readonly source: string;
}

function parseNamed(file: PatternsFile): unknown {
  try {
    return JSON.parse(file.text);
  } catch (error: unknown) {
    throw new Error(`${file.source}: ${String(error)}`);
  }
}

function extraPatterns(repository: string, recorded: StoredCensus | null): PatternsFile | undefined {
  const patternsPath = join(repository, '.tometo', 'patterns.json');

  if (existsSync(patternsPath)) {
    return { text: readFileSync(patternsPath, 'utf8'), source: patternsPath };
  }

  return recorded?.patterns === undefined ? undefined : { text: recorded.patterns, source: censusPatterns };
}

const censusPatterns = `${censusRef}:patterns.json (a .tometo/patterns.json in the checkout is read instead)`;

function branchName(rev: string): string {
  return rev.replace(/^origin\//, '');
}

function pathspecs(paths: readonly string[], exclude: readonly string[]): string[] {
  return [...paths.map((glob) => `:(top,glob)${glob}`), ...exclude.map((glob) => `:(top,exclude,glob)${glob}`)];
}

// A hit's text is cut to this many characters, so a minified or scraped line does not swell the shared census.
const hitTextCap = 200;

const characterSegmenter = new Intl.Segmenter();

function cut(text: string): string {
  const characters = Array.from(characterSegmenter.segment(text), ({ segment }) => segment);

  return characters.length > hitTextCap ? `${characters.slice(0, hitTextCap).join('')}...` : text;
}

/** One line git grep found: its path as git gave it, its line number, and its text trimmed and cut to hitTextCap. */
export interface GrepHit {
  readonly path: string;
  readonly line: string;
  readonly text: string;
}

/** The hits of git grep -z output at commit `sha`. */
function grepHits(stdout: string, sha: string): readonly GrepHit[] {
  const prefix = `${sha}:`;

  return stdout
    .split('\n')
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length))
    .flatMap((line) => {
      // git grep -z ends the path and the line number with NUL, so a path holding `:<digits>:` stays whole.
      const match = /([^\0]*)\0(\d+)\0(.*)/s.exec(line);

      if (match === null) {
        return [];
      }

      // Stryker disable next-line StringLiteral: a match fills every group, so no default applies
      const [, path = '', lineNo = '', text = ''] = match;

      // The census refuses such a path on read, so a hit in it is left out rather than make the census unreadable.
      return unprintablePattern.test(path) ? [] : [{ path, line: lineNo, text: cut(text.trim()) }];
    });
}

/**
 * A hit as the census holds it, `path:line: text`; the delta compares hits by path and text, so moved lines are not
 * new, and both censuses it compares cut their text in grepHits.
 */
function hitText(hit: GrepHit): string {
  return `${hit.path}:${hit.line}: ${hit.text}`;
}

/** The hits of git grep -z output at commit `sha`, as the census holds them. */
export function parseGrep(stdout: string, sha: string): readonly string[] {
  return grepHits(stdout, sha).map(hitText);
}

function hitKey(hit: string): string {
  const parts = splitHit(hit);

  return parts === null ? hit : `${parts.path}\u0000${parts.text}`;
}

/** One commit of the checkout, read without checking it out. */
interface Revision {
  readonly sha: string;
  /** The same checkout at another commit. */
  readonly at: (sha: string) => Revision;
  /** Whether the checkout has this commit. */
  readonly has: () => Promise<boolean>;
  /** Whether this commit is `later` or one of its ancestors. */
  readonly isAncestorOf: (later: Revision) => Promise<boolean>;
  /** The number of non-merge commits from `earlier` to this one. */
  readonly commitsSince: (earlier: Revision) => Promise<number>;
  /** The hits of an extended regex in the files that match specs; what names the search in an error. */
  readonly grep: (regex: string, specs: readonly string[], what: string) => Promise<readonly GrepHit[]>;
}

/** The commit rev names in the checkout at cwd. */
export async function revisionNamed(cwd: string, env: Env, rev: string): Promise<Revision> {
  return revisionAt(cwd, env, await gitAsync(cwd, ['rev-parse', '--verify', `${rev}^{commit}`], env));
}

function revisionAt(cwd: string, env: Env, sha: string): Revision {
  return {
    sha,
    at: (other) => revisionAt(cwd, env, other),
    has: async () => (await runGitAsync(cwd, ['cat-file', '-e', `${sha}^{commit}`], env)).code === 0,
    isAncestorOf: async (later) =>
      (await runGitAsync(cwd, ['merge-base', '--is-ancestor', sha, later.sha], env)).code === 0,
    commitsSince: async (earlier) =>
      Number(await gitAsync(cwd, ['rev-list', '--no-merges', '--count', `${earlier.sha}..${sha}`], env)),
    grep: async (regex, specs, what) => {
      const grep = await runGitAsync(cwd, grepArgs(regex, sha, specs), env);

      if (grepFailed(grep.code, grep.stderr)) {
        throw new Error(`git grep for ${what}: ${grep.stderr.trim()}`);
      }

      return grepHits(grep.stdout, sha);
    },
  };
}

// git grep exits 1 when nothing matches, and also when it could not read a file, which it reports only on stderr.
function grepFailed(code: number, stderr: string): boolean {
  // Stryker disable next-line MuirProteusJsNumericLiteral: git exits 0, 1 or 128 and above, so > 1 and > 2 split them alike
  return code > 1 || /^error: /m.test(stderr);
}

function grepArgs(regex: string, sha: string, specs: readonly string[]): readonly string[] {
  return [
    '-c',
    'core.quotePath=false',
    'grep',
    '--no-color',
    '--full-name',
    '-z',
    '-n',
    '-I',
    '-E',
    '-e',
    regex,
    sha,
    '--',
    ...specs,
  ];
}

/** The revision, or null when the checkout lacks its commit. */
async function present(revision: Revision): Promise<Revision | null> {
  return (await revision.has()) ? revision : null;
}

/** The census of revision, which rev names. */
export async function censusAt(
  revision: Revision,
  rev: string,
  set: PatternSet,
  now: Date,
  nameInErrors: (id: string) => string,
): Promise<Census> {
  const greps = set.patterns.map(
    async (pattern) =>
      [
        pattern.id,
        await revision.grep(
          pattern.regex,
          pathspecs(pattern.paths.length === 0 ? sourceGlobs : pattern.paths, set.exclude),
          nameInErrors(pattern.id),
        ),
      ] as const,
  );
  const found = findDuplicates(revision, set.exclude);
  await Promise.allSettled([...greps, found]);
  const results = await Promise.all(greps);
  const duplicates = await found;

  return {
    rev: branchName(rev),
    sha: revision.sha,
    takenAt: now.toISOString(),
    counts: Object.fromEntries(results.map(([id, hits]) => [id, hits.length])),
    hits: Object.fromEntries(results.map(([id, hits]) => [id, hits.slice(0, hitCap).map(hitText)])),
    duplicates,
  };
}

const dotDirectories = '**/.*/**';

interface Definition {
  readonly name: string;
  readonly path: string;
}

/** A file at `tip` that defines a name another file there defines too, where it did not define that name at `fork`. */
export interface PlantedDuplicate {
  readonly name: string;
  readonly path: string;
  readonly other: string;
}

/**
 * The first duplicate the commits from `fork` to `tip` planted, as the census of the checkout at `clone` counts
 * definitions, leaving out what it excludes.
 */
export function plantedDuplicate(clone: Clone, fork: string, tip: string): PlantedDuplicate | undefined {
  const read = readCensusAt(clone.path, censusRef);
  const { set } = patternSetOf(extraPatterns(clone.path, read.kind === 'census' ? read : null));
  const before = new Set(
    definitionsAtCommit(clone.path, fork, set.exclude).map(({ name, path }) => `${name}\u0000${path}`),
  );

  return Object.entries(duplicatesIn(definitionsAtCommit(clone.path, tip, set.exclude)))
    .flatMap(([name, paths]) =>
      paths.flatMap((path) => {
        const [other] = paths.filter((candidate) => candidate !== path);

        return before.has(`${name}\u0000${path}`) || other === undefined ? [] : [{ name, path, other }];
      }),
    )
    .at(0);
}

function definitionsAtCommit(cwd: string, sha: string, exclude: readonly string[]): readonly Definition[] {
  const grep = runGit(cwd, grepArgs(definitionPrefilter, sha, definitionSpecs(exclude)), noLazyFetch);

  // Stryker disable next-line MuirProteusJsNumericLiteral: status is null only when a signal ends git, which no test sends
  if (grepFailed(grep.status ?? 2, grep.stderr)) {
    throw new Error(`git grep for definitions: ${grep.stderr.trim()}`);
  }

  return definitionsIn(grepHits(grep.stdout, sha));
}

function definitionSpecs(exclude: readonly string[]): readonly string[] {
  return pathspecs(sourceGlobs, [...exclude, '**/*.spec.*', '**/*.test.*', '**/*.d.ts', dotDirectories]);
}

async function definitionsAt(revision: Revision, exclude: readonly string[]): Promise<readonly Definition[]> {
  return definitionsIn(await revision.grep(definitionPrefilter, definitionSpecs(exclude), 'definitions'));
}

/** The module-scope definitions among the hits of the definition prefilter, each with the path git gave its hit. */
export function definitionsIn(hits: readonly GrepHit[]): readonly Definition[] {
  return hits.flatMap((hit) => {
    const name = definedName(hit.text);

    return name === undefined ? [] : [{ name, path: hit.path }];
  });
}

async function findDuplicates(
  revision: Revision,
  exclude: readonly string[],
): Promise<Readonly<Record<string, readonly string[]>>> {
  return duplicatesIn(await definitionsAt(revision, exclude));
}

/** Each name two or more files define, with those files in code-unit order, the names in the same order. */
function duplicatesIn(definitions: readonly Definition[]): Readonly<Record<string, readonly string[]>> {
  const byName = Map.groupBy(definitions, (item) => item.name);

  return Object.fromEntries(
    [...byName.entries()]
      .map(([name, items]) => [name, [...new Set(items.map((item) => item.path))].sort()] as const)
      .filter(([, paths]) => paths.length > 1)
      .sort(([a], [b]) => byCodeUnit(a, b)),
  );
}

export function diffDuplicates(before: Census | null, after: Census): readonly string[] {
  if (before === null) {
    return [];
  }

  return Object.entries(after.duplicates)
    .filter(([name, paths]) => paths.some((path) => ownEntry(before.duplicates, name)?.includes(path) !== true))
    .map(([name]) => name);
}

/**
 * One `+ duplicate` line per new duplicate: its files that define the name since the previous census apart from
 * those that did before, by the previous census or, for a name it did not list, by the definitions at its commit.
 */
function duplicateLines(
  before: Census | null,
  after: Census,
  newDuplicates: readonly string[],
  earlier: readonly Definition[],
): readonly string[] {
  return Object.entries(after.duplicates)
    .filter(([name]) => newDuplicates.includes(name))
    .map(([name, paths]) => {
      const already = paths.filter(
        (path) =>
          ownEntry(before?.duplicates, name)?.includes(path) === true ||
          earlier.some((item) => item.name === name && item.path === path),
      );
      const added = paths.filter((path) => !already.includes(path));

      return `+ duplicate ${name}: new ${added.join(', ')}${already.length === 0 ? '' : `; already ${already.join(', ')}`}`;
    });
}

function ownEntry<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

export function diffCensus(before: Census | null, after: Census): readonly PatternDelta[] {
  return Object.entries(after.counts).map(([id, count]) => {
    const previous = ownEntry(before?.hits, id);
    const seen = new Map<string, number>();

    // Stryker disable next-line ArrayDeclaration: with no previous hits, added is replaced by [] below
    for (const hit of previous ?? []) {
      const key = hitKey(hit);
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }

    const added = (ownEntry(after.hits, id) ?? []).filter((hit) => {
      const key = hitKey(hit);
      // Stryker disable next-line MuirProteusJsNumericLiteral: an unseen key fails left > 0 at -1 as at 0
      const left = seen.get(key) ?? 0;

      if (left > 0) {
        seen.set(key, left - 1);

        return false;
      }

      return true;
    });

    return {
      id,
      before: ownEntry(before?.counts, id) ?? null,
      after: count,
      added: previous === undefined ? [] : added,
    };
  });
}

function formatDelta(deltas: readonly PatternDelta[]): readonly string[] {
  const rows = deltas.map((delta) => {
    const change = delta.before === null ? 'new' : String(delta.after - delta.before).replace(/^(?=\d)/, '+');

    return `${delta.id.padEnd(30)} ${String(delta.after).padStart(6)}  ${change}`;
  });
  const added = deltas.flatMap((delta) => delta.added.map((hit) => `+ [${delta.id}] ${hit}`));

  return [`${'pattern'.padEnd(30)} ${'count'.padStart(6)}  change`, ...rows, '', ...added];
}

function readRepository(cwd: string): {
  readonly repository: Clone;
  readonly recorded: StoredCensus | null;
  readonly extraFile: PatternsFile | undefined;
} {
  const clone = openClone(cwd);
  const read = readCensusAt(clone.path, censusRef);

  if (read.kind === 'not a census') {
    throw new Error(
      `${censusRef} in ${clone.path} is not a census; delete it (git -C "${clone.path}" update-ref -d ${censusRef}), and the next tick records a new one`,
    );
  }

  const recorded = read.kind === 'census' ? read : null;

  return { repository: clone, recorded, extraFile: extraPatterns(clone.path, recorded) };
}

function patternSetOf(extraFile: PatternsFile | undefined): {
  readonly extra: PatternSet | null;
  readonly set: PatternSet;
} {
  const extra = extraFile === undefined ? null : parsePatternSet(parseNamed(extraFile), extraFile.source);
  // Stryker disable next-line StringLiteral: the bundled patterns.json is valid, so its name appears in no message
  const set = mergePatternSets(parsePatternSet(bundledPatterns, 'patterns.json'), extra);

  return { extra, set };
}

function repositoryPatternLine({ id, regex, paths }: Pattern): string {
  return `repository pattern ${id}: ${regex}${paths.length === 0 ? '' : ` in ${paths.join(', ')}`}`;
}

async function censusCommand(argv: readonly string[], io: Io): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    options: {
      rev: { type: 'string' },
      seed: { type: 'boolean', default: false },
    },
  });
  const { rev } = values;

  if (rev === undefined) {
    io.err('usage: census.ts --rev <rev> [--seed]\n');

    return 2;
  }

  const { repository, recorded, extraFile, env } = inRun(io.env, () => ({
    ...readRepository(io.cwd),
    env: gitEnv(io.cwd),
  }));
  const before = recorded?.census ?? null;
  const { extra, set } = patternSetOf(extraFile);
  const fromExtra = new Set(extra?.patterns.map(({ id }) => id));
  const nameInErrors = (id: string): string =>
    extraFile !== undefined && fromExtra.has(id) ? `${id} from ${extraFile.source}` : id;
  const revision = await revisionNamed(io.cwd, env, rev);
  const after = await censusAt(revision, rev, set, new Date(), nameInErrors);
  const deltas = diffCensus(before, after);
  const serialize = (census: Census): string => `${JSON.stringify(census, null, 2)}\n`;
  const changed = recorded === null || serialize({ ...after, takenAt: recorded.census.takenAt }) !== recorded.text;
  // The previous census's commit, when this checkout has it.
  const previous = before === null ? null : await present(revision.at(before.sha));

  const grew = deltas.filter((delta) => delta.before !== null && delta.after > delta.before).map((delta) => delta.id);
  const newDuplicates = diffDuplicates(before, after);
  // A name that was defined in one file only had no entry in the previous census, so that file is found at its commit.
  const earlier = previous === null || newDuplicates.length === 0 ? [] : await definitionsAt(previous, set.exclude);
  const summary = {
    sha: after.sha,
    previousSha: previous?.sha ?? null,
    behind: previous !== null && previous.sha !== revision.sha && (await revision.isAncestorOf(previous)),
    commits: previous === null ? null : await revision.commitsSince(previous),
    grew,
    newHits: deltas.reduce((sum, delta) => sum + delta.added.length, 0),
    newDuplicates,
  };

  if (changed) {
    inRun(io.env, () => {
      writePendingCensus(repository, after.sha, serialize(after), extraFile?.text);
    });
  }

  const seed = values.seed ? seedList(after) : [];
  const capped = Object.entries(after.counts)
    .filter(([, count]) => count > hitCap)
    .map(([id]) => id);
  const lines = [
    ...(extra?.patterns.map(repositoryPatternLine) ?? []),
    ...formatDelta(deltas),
    ...(capped.length === 0 ? [] : [`hits capped at ${String(hitCap)}: ${capped.join(', ')}`]),
    ...duplicateLines(before, after, newDuplicates, earlier),
    ...seed,
  ];
  io.out(`${lines.map(escapeUnprintable).join('\n')}\n${JSON.stringify(summary)}\n`);

  return 0;
}

export async function run(argv: readonly string[], io: Io): Promise<number> {
  return runAsyncCommand('census', io, () => censusCommand(argv, io));
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await run(process.argv.slice(2), processIo());
}
