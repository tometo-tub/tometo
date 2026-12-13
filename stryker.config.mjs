// @ts-check
// The garden and census tests build git repositories (about a minute a run each), so mutate one script at a time
// against its own tests:
//   npm exec -- nx mutate-weeds tometo      (one mutate-<script> target per script; mutate runs them all)
// A script split into modules mutates each of them: MUTATE=store mutates store-git.ts, store-log.ts and the rest.
// The specs themselves are mutated by stryker.test-code.config.mjs.
// While iterating, add --incremental (and --mutate "<file>:<from>-<to>" for the changed lines) to rerun only the
// mutants whose code or covering tests changed. Run once without it before calling a change done: an incremental run
// copies older results into the report, and it misses changes to test utilities, fixtures and config.
import { globSync } from 'node:fs';
import { muirProteusJsMutators } from '@muirjs/proteus-js';
import { muirProteusNodeMutators } from '@muirjs/proteus-node';
import { base } from './stryker.base.mjs';

const { MUTATE: script = '*' } = process.env;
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
  ...base,
  muirSirynNodeTest: { testFiles: [testFiles] },
  incrementalFile: `reports/stryker-incremental/${script === '*' ? 'all' : script}.json`,
  tsconfigFile: 'plugins/tometo/tsconfig.json',
  thresholds: { high: 100, low: 100, break: 100 },
  mutate: [...mutated, ...notMutated.map((glob) => `!${glob}`)],
};

export default config;
