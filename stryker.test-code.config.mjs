// @ts-check
// Mutation testing for the plugin's specs with the mutators of @muirjs/proteus-node-test (its README lists them):
// each mutant weakens an assertion, and a test must fail for it. One spec at a time, named by its module, or all:
//   MUTATE=store-sync npm exec -- nx mutate-test-code tometo      (unset, MUTATE takes every spec)
// The mutated spec is also the spec the runner runs, so the test that holds a mutant runs it.
import { globSync } from 'node:fs';
import { muirProteusNodeTestMutators } from '@muirjs/proteus-node-test';
import { base } from './stryker.base.mjs';

const { MUTATE: selected = '*' } = process.env;
const specs = `plugins/tometo/skills/*/scripts/${selected}.test.ts`;

// A run with no mutants passes the 100% threshold, so a MUTATE that names no spec must fail here.
if (globSync(specs).length === 0) {
  throw new Error(`MUTATE=${selected} names no spec`);
}

// Removes Stryker's own mutators and installs the assertion mutators.
await muirProteusNodeTestMutators();

const name = selected === '*' ? 'all' : selected;

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  ...base,
  muirSirynNodeTest: { testFiles: [specs] },
  incrementalFile: `reports/stryker-incremental/${name}.test-code.json`,
  tsconfigFile: 'plugins/tometo/tsconfig.json',
  htmlReporter: { fileName: `reports/mutation/${name}.test-code.html` },
  thresholds: { high: 100, low: 100, break: 100 },
  mutate: [specs],
};

export default config;
