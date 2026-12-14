// @ts-check
// Mutation testing for the eval tooling in tools/evals, one module at a time or all of them:
//   MUTATE=eval-grade npm exec -- nx mutate tools      (MUTATE names a module of tools/evals; unset, it takes all)
// Every tools/evals spec runs, since several specs cover modules other than their own. The Node.js and
// numeric-literal mutators run beside Stryker's own, as the plugin's stryker.config.mjs does; the specs themselves are
// mutated by tools/stryker.test-code.config.mjs.
// A module's command-line section has no unit tests by design; a Stryker disable comment where the untested part
// starts says so.
import { muirProteusJsMutators } from '@muirjs/proteus-js';
import { muirProteusNodeMutators } from '@muirjs/proteus-node';
import { strykerConfig } from '../stryker.base.mjs';

const config = strykerConfig('tools', 'code');

await muirProteusNodeMutators();
await muirProteusJsMutators({ MuirProteusJsNumericLiteral: true });

export default config;
