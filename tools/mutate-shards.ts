// Plans the mutate workflow's shards: each script, eval module and spec in line ranges small enough for one CI job,
// only for the groups a change reaches. Repository-only; nothing here ships with the plugin.
//   node tools/mutate-shards.ts --all [--project tometo|tools] [--mutate <group>]
//   node tools/mutate-shards.ts --base <commit>
// Prints `matrix=<json>` for $GITHUB_OUTPUT, the matrix's include list being the shards (empty when nothing is due).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { groupOf, type Kind, type Project, runsSpec, strykerConfigOf, strykerConfigs } from './mutation-groups.ts';

export interface Shard {
  readonly project: Project;
  readonly mutate: string;
  readonly range: string;
  readonly name: string;
  readonly inputs: string;
  readonly config: string;
}

// Lines per shard, sized for a slowest job of about ten minutes against the 15-minute limit. Measured worst cases in
// CI, seconds per line: store 16, garden 7, weeds 3.4, the rest 2.4, census 1.8.
// Test code: the first CI run (2026-12-13) took at most 95 s a job over 300 spec lines of store or garden, whose
// tests build repositories, and 600 of the rest, so these chunks still leave a wide margin.
const chunkLines: Readonly<
  Record<Kind, { readonly groups: Readonly<Record<string, number>>; readonly other: number }>
> = {
  code: { groups: { store: 30, garden: 80, census: 300, weeds: 150 }, other: 200 },
  'test-code': { groups: { store: 1200, garden: 1200 }, other: 2400 },
};

// A file depends on every known file it names in a quoted relative path or bare file name: what it imports, and the
// scripts and data its tests start or read by name, as `join(import.meta.dirname, 'garden.ts')`.
function dependenciesOf(sources: ReadonlyMap<string, string>, path: string): readonly string[] {
  return [...(sources.get(path) ?? '').matchAll(/'((?:\.\.?\/)*[\w.-]+(?:\/[\w.-]+)*\.\w+)'/g)]
    .map(([, name = '']) => posix.join(posix.dirname(path), name))
    .filter((dependency) => sources.has(dependency));
}

function reached(sources: ReadonlyMap<string, string>, roots: readonly string[]): ReadonlySet<string> {
  const seen = new Set<string>();
  const pending = [...roots];

  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    if (!seen.has(path)) {
      seen.add(path);
      pending.push(...dependenciesOf(sources, path));
    }
  }

  return seen;
}

// Files every mutation run depends on: a change to one plans every group, and their contents go into every shard's
// inputs when sources holds them.
export const shared: ReadonlySet<string> = new Set([
  'package-lock.json',
  'plugins/tometo/package-lock.json',
  // Its type and imports fields decide how every script loads.
  'plugins/tometo/package.json',
  'stryker.base.mjs',
  ...strykerConfigs,
  'tools/mutation-groups.ts',
  'tsconfig.base.json',
  'plugins/tometo/tsconfig.json',
  'tools/tsconfig.json',
  '.github/workflows/mutate.yml',
  'tools/mutate-shards.ts',
]);

interface Plan {
  readonly wanted: boolean;
  readonly inputs: string;
}

export function planShards(sources: ReadonlyMap<string, string>, changed: readonly string[] | 'all'): Shard[] {
  const paths = [...sources.keys()];
  const files = [...sources].flatMap(([path, text]) => {
    const group = groupOf(path);

    return group === undefined ? [] : [{ path, text, ...group }];
  });
  type File = (typeof files)[number];
  const keyOf = ({ project, mutate, kind }: File): string => `${project}/${mutate}/${kind}`;
  const plan = ({ project, mutate, kind }: File, members: readonly File[]): Plan => {
    const specs = kind === 'code' ? paths.filter((path) => runsSpec(project, mutate, path)) : [];
    const roots = [...members.map(({ path }) => path), ...specs];
    const reach = reached(sources, roots);
    // Stryker's incremental mode compares the group's own scripts and specs itself; everything else they reach, and
    // the shared files, go into the cache key, so a cached report is reused only while those files are unchanged.
    const hash = createHash('sha256');
    const keyed = [...reach].filter((path) => !roots.includes(path));

    for (const path of [...keyed, ...paths.filter((path) => shared.has(path))].sort()) {
      hash.update(`${path}\0${sources.get(path) ?? ''}\0`);
    }

    return {
      wanted: changed === 'all' || changed.some((path) => shared.has(path) || reach.has(path)),
      inputs: hash.digest('hex'),
    };
  };

  const plans = new Map(
    [...Map.groupBy(files, keyOf).values()].flatMap((members) => {
      const [first] = members;

      return first === undefined ? [] : [[keyOf(first), plan(first, members)] as const];
    }),
  );

  return files.flatMap((member) => {
    const { path, text, project, mutate, kind } = member;
    const { wanted = false, inputs = '' } = plans.get(keyOf(member)) ?? {};

    if (!wanted) {
      return [];
    }

    const file = posix.basename(path);
    const chunk = chunkLines[kind];

    return ranges(text, chunk.groups[mutate.split('-')[0] ?? mutate] ?? chunk.other).map(
      ([from, to], index): Shard => ({
        project,
        mutate,
        range: `${path}:${String(from)}-${String(to)}`,
        name: `${file}-${String(index + 1)}`,
        inputs,
        config: strykerConfigOf(project, kind),
      }),
    );
  });
}

// The lines a `// Stryker disable` comment (not `next-line`) covers, up to its restore. Stryker ignores such a comment
// above the range it mutates, so a range that starts among these lines would mutate code the comment disables. A
// directive is a line or block comment that starts its line, as Stryker reads one with at most one space before
// `Stryker`; any restore ends the region, whatever mutators it names.
function disabledLines(text: string): ReadonlySet<number> {
  const disabled = new Set<number>();
  let open = false;

  for (const [index, line] of text.split('\n').entries()) {
    if (open) {
      disabled.add(index + 1);
    }

    if (/^\s*(?:\/\/|\/\*)\s?Stryker disable(?! next-line)/.test(line)) {
      open = true;
    } else if (/^\s*(?:\/\/|\/\*)\s?Stryker restore/.test(line)) {
      open = false;
    }
  }

  return disabled;
}

// Consecutive ranges of about `chunk` lines each; a range that would end before a disabled line takes it in.
function ranges(text: string, chunk: number): readonly (readonly [number, number])[] {
  const length = text.split('\n').length;
  const disabled = disabledLines(text);
  const planned: (readonly [number, number])[] = [];

  for (let from = 1; from <= length;) {
    let to = Math.min(from + chunk - 1, length);

    while (disabled.has(to + 1)) {
      to += 1;
    }

    planned.push([from, to]);
    from = to + 1;
  }

  return planned;
}

// Stryker disable all: the command-line section has no unit tests; the workflow's plan job runs it.
function git(args: readonly string[]): string {
  return execFileSync('git', args, { encoding: 'utf8' });
}

// The plan job runs this before npm ci, so it imports only Node.js built-ins.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      all: { type: 'boolean', default: false },
      base: { type: 'string' },
      project: { type: 'string' },
      mutate: { type: 'string' },
    },
  });

  if (values.all === (values.base !== undefined)) {
    throw new Error('usage: mutate-shards.ts --all [--project <project>] [--mutate <group>] | --base <commit>');
  }

  const paths = git(['ls-files', '--', 'plugins/tometo/skills/*/scripts/*', 'tools/evals/*', ...shared])
    .split('\n')
    .filter((path) => path !== '');
  const sources = new Map(paths.map((path) => [path, readFileSync(path, 'utf8')]));
  const changed =
    values.base === undefined
      ? 'all'
      : git(['diff', '--name-only', '--end-of-options', values.base, 'HEAD'])
          .split('\n')
          .filter((path) => path !== '');
  const shards = planShards(sources, changed).filter(
    ({ project, mutate }) =>
      (values.project === undefined || values.project === project) &&
      (values.mutate === undefined || values.mutate === mutate),
  );

  // A matrix takes at most 256 jobs, and a shard's name keys its cache and its report artifact.
  if (shards.length > 256 || new Set(shards.map(({ name }) => name)).size < shards.length) {
    throw new Error(`${String(shards.length)} shards: more than a matrix takes, or two with one name`);
  }

  process.stdout.write(`matrix=${JSON.stringify({ include: shards })}\n`);
}
// Stryker restore all
