// @ts-check
// Mutation testing for the eval tooling's specs with the mutators of @muirjs/proteus-node-test, as the plugin's
// stryker.test-code.config.mjs does, one spec at a time or all of them:
//   MUTATE=eval-grade npm exec -- nx mutate-test-code tools      (MUTATE names a spec of tools/evals by its module)
// Like tools/stryker.config.mjs, it reports a score and fails no build.
import { muirProteusNodeTestMutators } from '@muirjs/proteus-node-test';
import { strykerConfig } from '../stryker.base.mjs';

const config = strykerConfig('tools', 'test-code');

// Removes Stryker's own mutators and installs the assertion mutators.
await muirProteusNodeTestMutators();

export default config;
