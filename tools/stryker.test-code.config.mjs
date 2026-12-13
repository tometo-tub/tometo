// @ts-check
// Mutation testing for the eval tooling's specs with the mutators of @muirjs/proteus-node-test, as the plugin's
// stryker.test-code.config.mjs does, one spec at a time or all of them:
//   MUTATE=eval-grade npm exec -- nx mutate-test-code tools      (MUTATE names a spec of tools/evals by its module)
// Like tools/stryker.config.mjs, it reports a score and fails no build.
import { globSync } from 'node:fs';
import { muirProteusNodeTestMutators } from '@muirjs/proteus-node-test';
import { base } from '../stryker.base.mjs';

const { MUTATE: selected = '*' } = process.env;
const specs = `tools/evals/${selected}.test.ts`;

// A MUTATE that names no spec would mutate nothing, and a run with no mutants reports no survivors.
if (globSync(specs).length === 0) {
  throw new Error(`MUTATE=${selected} names no spec in tools/evals`);
}

// Removes Stryker's own mutators and installs the assertion mutators.
await muirProteusNodeTestMutators();

const name = selected === '*' ? 'all' : selected;

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  ...base,
  muirSirynNodeTest: { testFiles: [specs] },
  incrementalFile: `reports/stryker-incremental/tools-evals-${name}.test-code.json`,
  tsconfigFile: 'tools/tsconfig.json',
  htmlReporter: { fileName: `reports/mutation/tools-evals-${name}.test-code.html` },
  thresholds: { high: 100, low: 90, break: null },
  mutate: [specs],
};

export default config;
