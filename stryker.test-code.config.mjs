// @ts-check
// Mutation testing for the plugin's specs: each mutant makes an assertion fail, empties the code a try/catch checks,
// or makes the code assert.throws checks throw an unrelated error, and a test must fail for it. One script's specs at
// a time, as stryker.config.mjs takes them, or all of them:
//   MUTATE=weeds npm exec -- nx mutate-test-code tometo      (unset, MUTATE takes every spec)
// The mutated specs are also the specs the runner runs, so the test that holds a mutant runs it.
import { globSync } from 'node:fs';
import { muirProteusNodeTestMutators } from '@muirjs/proteus-node-test';
import { base } from './stryker.base.mjs';

const { MUTATE: script = '*' } = process.env;
const specs = `plugins/tometo/skills/*/scripts/${script}*.test.ts`;

// A run with no mutants passes the 100% threshold, so a MUTATE that names no spec must fail here.
if (globSync(specs).length === 0) {
  throw new Error(`MUTATE=${script} names no spec`);
}

// Removes Stryker's own mutators and installs the assertion mutators.
await muirProteusNodeTestMutators();

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  ...base,
  muirSirynNodeTest: { testFiles: [specs] },
  incrementalFile: `reports/stryker-incremental/${script === '*' ? 'all' : script}.test-code.json`,
  tsconfigFile: 'plugins/tometo/tsconfig.json',
  thresholds: { high: 100, low: 100, break: 100 },
  mutate: [specs],
};

export default config;
