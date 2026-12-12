// @ts-check
// Mutation testing for the eval tooling in tools/evals, one module at a time or all of them:
//   MUTATE=eval-grade npm exec -- nx mutate tools      (MUTATE names a module of tools/evals; unset, it takes all)
// Every tools/evals spec runs, since several specs cover modules other than their own. The node:test runner of
// @muirjs/siryn-node-test runs per mutant only the tests that cover it, and the Node.js and numeric-literal mutators
// run beside Stryker's own, as the plugin's stryker.config.mjs does.
// A module's command-line section has no unit tests by design; a Stryker disable comment where the untested part
// starts says so.
import { globSync } from 'node:fs';
import { muirProteusJsMutators } from '@muirjs/proteus-js';
import { muirProteusNodeMutators } from '@muirjs/proteus-node';

const { MUTATE: selected = '*', CI: ci } = process.env;
const evals = 'tools/evals';
const testFiles = `${evals}/*.test.ts`;
const mutated = [`${evals}/${selected}.ts`];
const notMutated = [testFiles];

// A MUTATE that names no module would mutate nothing, and a run with no mutants reports no survivors.
if (globSync(mutated, { exclude: notMutated }).length === 0) {
  throw new Error(`MUTATE=${selected} names no module in ${evals}`);
}

await muirProteusNodeMutators();
await muirProteusJsMutators({ MuirProteusJsNumericLiteral: true });

const name = selected === '*' ? 'all' : selected;

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  appendPlugins: ['@muirjs/siryn-node-test'],
  testRunner: 'muir-siryn-node-test',
  muirSirynNodeTest: { testFiles: [testFiles] },
  coverageAnalysis: 'perTest',
  incrementalFile: `reports/stryker-incremental/tools-evals-${name}.json`,
  checkers: ['typescript'],
  tsconfigFile: 'tools/tsconfig.json',
  typescriptChecker: { prioritizePerformanceOverAccuracy: false },
  reporters: ['clear-text', ci ? 'progress-append-only' : 'progress', 'html'],
  htmlReporter: { fileName: `reports/mutation/tools-evals-${name}.html` },
  thresholds: { high: 100, low: 90, break: null },
  ignorePatterns: ['/.claude', '/.nx', '/.scratch', '/reports'],
  mutate: [...mutated, ...notMutated.map((glob) => `!${glob}`)],
};

export default config;
