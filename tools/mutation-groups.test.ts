import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runsSpec, scriptGroup, strykerRun } from './mutation-groups.ts';

const root = join(import.meta.dirname, '..');

test("a plugin script's group is its name before the first hyphen; a spec, a test utility or data is no script", () => {
  assert.deepEqual(
    ['store-sync.ts', 'weeds.ts', 'store-sync.test.ts', 'test-repo.ts', 'patterns.json'].map(scriptGroup),
    ['store', 'weeds', undefined, undefined, undefined],
  );
});

test('every plugin spec runs under the code group of some plugin script, so no spec drops out of a group run', () => {
  const folder = 'plugins/tometo/skills/garden/scripts';
  const files = readdirSync(join(root, folder));
  const groups = [...new Set(files.flatMap((file) => scriptGroup(file) ?? []))];

  assert.deepEqual(
    files.filter(
      (file) => file.endsWith('.test.ts') && !groups.some((group) => runsSpec('tometo', group, `${folder}/${file}`)),
    ),
    [],
  );
});

test("a plugin code run mutates the group's modules apart from specs and test utilities, starting the specs of its name", () => {
  const run = strykerRun('tometo', 'code', 'store', root);
  const scripts = 'plugins/tometo/skills/*/scripts';

  assert.deepEqual(run.mutate, [
    `${scripts}/store.ts`,
    `${scripts}/store-*.ts`,
    `!${scripts}/*.test.ts`,
    `!${scripts}/test-*.ts`,
  ]);
  assert.deepEqual(run.muirSirynNodeTest.testFiles, [`${scripts}/store.test.ts`, `${scripts}/store-*.test.ts`]);
});

test("a plugin code run starts no spec of a longer name that only begins with the group's", () => {
  const folder = 'plugins/tometo/skills/garden/scripts';

  assert.deepEqual(
    [
      runsSpec('tometo', 'garden', `${folder}/gardener-hook.test.ts`),
      runsSpec('tometo', 'garden', `${folder}/garden-bed.test.ts`),
    ],
    [false, true],
  );
});

test('an eval code run mutates one module and starts every eval spec', () => {
  const run = strykerRun('tools', 'code', 'eval-grade', root);

  assert.deepEqual(run.mutate, ['tools/evals/eval-grade.ts', '!tools/evals/*.test.ts', '!tools/evals/test-*.ts']);
  assert.deepEqual(run.muirSirynNodeTest.testFiles, ['tools/evals/*.test.ts']);
});

test('a test-code run mutates and starts only the spec it names', () => {
  const run = strykerRun('tometo', 'test-code', 'store-sync', root);
  const spec = 'plugins/tometo/skills/*/scripts/store-sync.test.ts';

  assert.deepEqual([run.mutate, run.muirSirynNodeTest.testFiles], [[spec], [spec]]);
});

test('each project and kind writes its reports to files of its own, named all when MUTATE is unset', () => {
  const runs = [
    strykerRun('tometo', 'code', undefined, root),
    strykerRun('tometo', 'test-code', undefined, root),
    strykerRun('tools', 'code', undefined, root),
    strykerRun('tools', 'test-code', undefined, root),
  ];

  assert.deepEqual(
    runs.map(({ incrementalFile, htmlReporter }) => [incrementalFile, htmlReporter.fileName]),
    [
      ['reports/stryker-incremental/all.json', 'reports/mutation/all.html'],
      ['reports/stryker-incremental/all.test-code.json', 'reports/mutation/all.test-code.html'],
      ['reports/stryker-incremental/tools-evals-all.json', 'reports/mutation/tools-evals-all.html'],
      ['reports/stryker-incremental/tools-evals-all.test-code.json', 'reports/mutation/tools-evals-all.test-code.html'],
    ],
  );
});

test('a MUTATE that names no group is refused, since a run with no mutants passes its threshold', () => {
  assert.throws(() => strykerRun('tometo', 'code', 'eval-grade', root), {
    message: 'MUTATE=eval-grade names no module in plugins/tometo/skills/*/scripts',
  });
  assert.throws(() => strykerRun('tools', 'test-code', 'store', root), {
    message: 'MUTATE=store names no spec in tools/evals',
  });
});
