import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planShards, shared } from './mutate-shards.ts';

const scripts = 'plugins/tometo/skills/garden/scripts';

function lines(count: number): string {
  return Array.from({ length: count }, (_, index) => `export const line${String(index)} = ${String(index)};`).join(
    '\n',
  );
}

test('a short script makes one shard over its whole file when every group is wanted', () => {
  const sources = new Map([[`${scripts}/cli.ts`, lines(3)]]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ project, mutate, range, name }) => ({ project, mutate, range, name })),
    [{ project: 'tometo', mutate: 'cli', range: `${scripts}/cli.ts:1-3`, name: 'cli.ts-1' }],
  );
});

test("a code shard names its project's Stryker config", () => {
  const sources = new Map([
    [`${scripts}/cli.ts`, lines(3)],
    ['tools/evals/eval-checks.ts', lines(3)],
  ]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ name, config }) => [name, config]),
    [
      ['cli.ts-1', 'stryker.config.mjs'],
      ['eval-checks.ts-1', 'tools/stryker.config.mjs'],
    ],
  );
});

test('a spec is a test-code group of its own, named by its module and run by the test-code config', () => {
  const sources = new Map([[`${scripts}/store-sync.test.ts`, lines(3)]]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ project, mutate, range, name, config }) => ({
      project,
      mutate,
      range,
      name,
      config,
    })),
    [
      {
        project: 'tometo',
        mutate: 'store-sync',
        range: `${scripts}/store-sync.test.ts:1-3`,
        name: 'store-sync.test.ts-1',
        config: 'stryker.test-code.config.mjs',
      },
    ],
  );
});

test('a spec with no script of its name still makes a test-code group', () => {
  const sources = new Map([[`${scripts}/git-processes.test.ts`, lines(3)]]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ mutate, name }) => [mutate, name]),
    [['git-processes', 'git-processes.test.ts-1']],
  );
});

test('an eval tooling spec makes a test-code shard named by its module, run by the tools test-code config', () => {
  const sources = new Map([['tools/evals/eval-checks.test.ts', lines(3)]]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ project, mutate, name, config }) => ({ project, mutate, name, config })),
    [
      {
        project: 'tools',
        mutate: 'eval-checks',
        name: 'eval-checks.test.ts-1',
        config: 'tools/stryker.test-code.config.mjs',
      },
    ],
  );
});

test("a script longer than its group's chunk splits into consecutive line ranges", () => {
  const sources = new Map([[`${scripts}/store-git.ts`, lines(70)]]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ mutate, range, name }) => [mutate, range, name]),
    [
      ['store', `${scripts}/store-git.ts:1-30`, 'store-git.ts-1'],
      ['store', `${scripts}/store-git.ts:31-60`, 'store-git.ts-2'],
      ['store', `${scripts}/store-git.ts:61-70`, 'store-git.ts-3'],
    ],
  );
});

test('a spec splits by the test-code chunk, which is smaller for groups whose tests build repositories', () => {
  const sources = new Map([
    [`${scripts}/cli.test.ts`, lines(2500)],
    [`${scripts}/store-git.test.ts`, lines(1300)],
  ]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ range }) => range),
    [
      `${scripts}/cli.test.ts:1-2400`,
      `${scripts}/cli.test.ts:2401-2500`,
      `${scripts}/store-git.test.ts:1-1200`,
      `${scripts}/store-git.test.ts:1201-1300`,
    ],
  );
});

test('a Stryker disable next-line comment opens no region, so the ranges keep their size', () => {
  const text = lines(70)
    .split('\n')
    .map((line, index) => (index === 29 ? '// Stryker disable next-line StringLiteral: one line' : line))
    .join('\n');
  const sources = new Map([[`${scripts}/store-git.ts`, text]]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ range }) => range),
    [`${scripts}/store-git.ts:1-30`, `${scripts}/store-git.ts:31-60`, `${scripts}/store-git.ts:61-70`],
  );
});

test('a block comment opens a Stryker disable region; directive text in a string or after two spaces opens none', () => {
  const text = lines(70)
    .split('\n')
    .map((line, index) => {
      const replaced = new Map([
        [5, "const text = 'a // Stryker disable all in a string';"],
        [10, '//  Stryker disable all: two spaces, which Stryker reads as no directive'],
        [24, '/* Stryker disable all: Windows only */'],
        [39, '/* Stryker restore all */'],
      ]);

      return replaced.get(index) ?? line;
    })
    .join('\n');
  const sources = new Map([[`${scripts}/store-git.ts`, text]]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ range }) => range),
    [`${scripts}/store-git.ts:1-40`, `${scripts}/store-git.ts:41-70`],
  );
});

test('no range starts inside a Stryker disable region, which Stryker ignores when the comment is outside the range', () => {
  const text = lines(70)
    .split('\n')
    .map((line, index) => {
      if (index === 24) {
        return '// Stryker disable all: Windows only';
      }

      return index === 39 ? '// Stryker restore all' : line;
    })
    .join('\n');
  const sources = new Map([[`${scripts}/store-git.ts`, text]]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ range }) => range),
    [`${scripts}/store-git.ts:1-40`, `${scripts}/store-git.ts:41-70`],
  );
});

test('an eval tooling module is a tools shard named by its whole module name', () => {
  const sources = new Map([['tools/evals/eval-checks.ts', lines(3)]]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ project, mutate, range, name }) => ({ project, mutate, range, name })),
    [{ project: 'tools', mutate: 'eval-checks', range: 'tools/evals/eval-checks.ts:1-3', name: 'eval-checks.ts-1' }],
  );
});

test('a change plans only the groups whose sources or specs import the changed file, directly or not', () => {
  const sources = new Map([
    [`${scripts}/log-guard.ts`, 'export const a = 1;'],
    [`${scripts}/log.ts`, "import { a } from './log-guard.ts';"],
    [`${scripts}/test-garden.ts`, "import { b } from './log.ts';"],
    [`${scripts}/garden.test.ts`, "import { c } from './test-garden.ts';"],
    [`${scripts}/garden.ts`, 'export const s = 1;'],
    [`${scripts}/cli.ts`, 'export const c = 1;'],
  ]);

  assert.deepEqual(
    planShards(sources, [`${scripts}/log-guard.ts`]).map(({ name }) => name),
    ['log-guard.ts-1', 'log.ts-1', 'garden.test.ts-1', 'garden.ts-1'],
  );
});

test('a test-code group is planned when its spec or a file the spec reaches changes, not for another change', () => {
  const sources = new Map([
    [`${scripts}/cli.ts`, 'export const c = 1;'],
    [`${scripts}/cli.test.ts`, "import { c } from './cli.ts';"],
    [`${scripts}/weeds.ts`, 'export const w = 1;'],
  ]);
  const planned = (path: string): readonly string[] =>
    planShards(sources, [path])
      .filter(({ config }) => config === 'stryker.test-code.config.mjs')
      .map(({ name }) => name);

  assert.deepEqual(planned(`${scripts}/cli.test.ts`), ['cli.test.ts-1']);
  assert.deepEqual(planned(`${scripts}/cli.ts`), ['cli.test.ts-1']);
  assert.deepEqual(planned(`${scripts}/weeds.ts`), []);
});

test('a change to the lockfile, a Stryker config, the workflow or this planner plans every group', () => {
  const sources = new Map([
    [`${scripts}/cli.ts`, lines(3)],
    [`${scripts}/cli.test.ts`, lines(3)],
    ['tools/evals/eval-checks.ts', lines(3)],
  ]);

  for (const path of shared) {
    assert.equal(planShards(sources, [path]).length, 3, path);
  }
});

test("a shard's inputs change with a file its group imports, not with the group's own scripts or specs", () => {
  const plan = (cli: string, utility: string, spec: string): string | undefined =>
    planShards(
      new Map([
        [`${scripts}/cli.ts`, `import { u } from './test-garden.ts';\n${cli}`],
        [`${scripts}/cli.test.ts`, spec],
        [`${scripts}/test-garden.ts`, utility],
      ]),
      'all',
    ).find(({ name }) => name === 'cli.ts-1')?.inputs;
  const base = plan('a', 'b', 'c');

  assert.equal(plan('A', 'b', 'c'), base, 'own script changed');
  assert.equal(plan('a', 'b', 'C'), base, 'own spec changed');
  assert.notEqual(plan('a', 'B', 'c'), base, 'imported utility changed');
});

test("a test-code shard's inputs change with the code its spec imports, not with the spec itself", () => {
  const plan = (cli: string, spec: string): string | undefined =>
    planShards(
      new Map([
        [`${scripts}/cli.ts`, cli],
        [`${scripts}/cli.test.ts`, `import { c } from './cli.ts';\n${spec}`],
      ]),
      'all',
    ).find(({ name }) => name === 'cli.test.ts-1')?.inputs;
  const base = plan('a', 'b');

  assert.equal(plan('a', 'B'), base, 'own spec changed');
  assert.notEqual(plan('A', 'b'), base, 'imported script changed');
});

test("every shard's inputs change with a file every run depends on", () => {
  const inputs = (lockfile: string): readonly string[] =>
    planShards(
      new Map([
        [`${scripts}/cli.ts`, lines(3)],
        ['tools/evals/eval-checks.ts', lines(3)],
        ['package-lock.json', lockfile],
      ]),
      'all',
    ).map((shard) => shard.inputs);
  const before = inputs('{}');
  const after = inputs('{"packages":{}}');

  assert.notEqual(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
});

test('a change plans the groups whose specs start the changed script by its file name', () => {
  const sources = new Map([
    [`${scripts}/store.ts`, 'export const s = 1;'],
    [`${scripts}/store.test.ts`, "import { gardenScript } from './test-garden.ts';"],
    [`${scripts}/test-garden.ts`, "export const gardenScript = join(import.meta.dirname, 'garden.ts');"],
    [`${scripts}/garden.ts`, 'export const t = 1;'],
  ]);

  assert.deepEqual(
    planShards(sources, [`${scripts}/garden.ts`]).map(({ name }) => name),
    ['store.ts-1', 'store.test.ts-1', 'garden.ts-1'],
  );
});

test('a data file a script imports is read but never mutated', () => {
  const sources = new Map([
    [`${scripts}/census.ts`, "import patterns from './patterns.json' with { type: 'json' };"],
    [`${scripts}/patterns.json`, '{}'],
  ]);

  assert.deepEqual(
    planShards(sources, [`${scripts}/patterns.json`]).map(({ name }) => name),
    ['census.ts-1'],
  );
});

test('a spec is mutated as test code and a test utility never', () => {
  const sources = new Map([
    [`${scripts}/cli.ts`, lines(3)],
    [`${scripts}/cli.test.ts`, lines(3)],
    [`${scripts}/test-garden.ts`, lines(3)],
  ]);

  assert.deepEqual(
    planShards(sources, 'all').map(({ name }) => name),
    ['cli.ts-1', 'cli.test.ts-1'],
  );
});
