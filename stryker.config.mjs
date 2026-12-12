// @ts-check
// The garden and census tests build git repositories (about a minute a run each), so mutate one script at a time
// against its own tests:
//   npm exec -- nx mutate-weeds tometo      (one mutate-<script> target per script; mutate runs them all)
// A script split into modules mutates each of them: MUTATE=store mutates store-git.ts, store-log.ts and the rest.
// The node:test runner of @muirjs/siryn-node-test runs per mutant only the tests that cover it, and the Node.js and
// numeric-literal mutators of @muirjs/proteus-node and @muirjs/proteus-js run beside Stryker's own.
// While iterating, add --incremental (and --mutate "<file>:<from>-<to>" for the changed lines) to rerun only the
// mutants whose code or covering tests changed. Run once without it before calling a change done: an incremental run
// copies older results into the report, and it misses changes to test utilities, fixtures and config.
import { globSync } from 'node:fs';
import { muirProteusJsMutators } from '@muirjs/proteus-js';
import { muirProteusNodeMutators } from '@muirjs/proteus-node';

const { MUTATE: script = '*', CI: ci } = process.env;
const scripts = 'plugins/tometo/skills/*/scripts';
const testFiles = `${scripts}/${script}*.test.ts`;
const mutated = [`${scripts}/${script}.ts`, `${scripts}/${script}-*.ts`];
const notMutated = [`${scripts}/*.test.ts`, `${scripts}/test-*.ts`];

// A MUTATE that names no script would mutate nothing, and a run with no mutants passes the 100% threshold.
if (globSync(mutated, { exclude: notMutated }).length === 0) {
  throw new Error(`MUTATE=${script} names no script in ${scripts}`);
}

await muirProteusNodeMutators();
await muirProteusJsMutators({ MuirProteusJsNumericLiteral: true });

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  appendPlugins: ['@muirjs/siryn-node-test'],
  testRunner: 'muir-siryn-node-test',
  muirSirynNodeTest: { testFiles: [testFiles] },
  coverageAnalysis: 'perTest',
  incrementalFile: `reports/stryker-incremental/${script === '*' ? 'all' : script}.json`,
  checkers: ['typescript'],
  tsconfigFile: 'plugins/tometo/tsconfig.json',
  // Grouped checks miss compile errors now and then, and with a break of 100 a missed one fails the run.
  typescriptChecker: { prioritizePerformanceOverAccuracy: false },
  // The progress reporter prints nothing without a terminal, as in CI.
  reporters: ['clear-text', ci ? 'progress-append-only' : 'progress', 'html'],
  thresholds: { high: 100, low: 100, break: 100 },
  // Eval workspaces, Claude Code worktrees, Nx's cache and old reports stay out of the sandbox.
  ignorePatterns: ['/.claude', '/.nx', '/.scratch', '/reports'],
  mutate: [...mutated, ...notMutated.map((glob) => `!${glob}`)],
};

export default config;
