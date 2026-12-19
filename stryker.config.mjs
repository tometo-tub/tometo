// @ts-check
// The garden and census tests build git repositories (about a minute a run each), so mutate one script at a time
// against its own tests:
//   npm exec -- nx mutate-weeds tometo      (one mutate-<script> target per script; mutate runs them all)
// A script split into modules mutates each of them: MUTATE=store mutates store-git.ts, store-log.ts and the rest.
// The specs themselves are mutated by stryker.test-code.config.mjs. tools/mutation-groups.ts owns the groups.
// While iterating, add --incremental (and --mutate "<file>:<from>-<to>" for the changed lines) to rerun only the
// mutants whose code or covering tests changed. Run once without it before calling a change done: an incremental run
// copies older results into the report, and it misses changes to test utilities, fixtures and config.
import { muirProteusJsMutators } from '@muirjs/proteus-js';
import { muirProteusNodeMutators } from '@muirjs/proteus-node';
import { strykerConfig } from './stryker.base.mjs';

const config = strykerConfig('tometo', 'code');

await muirProteusNodeMutators();
await muirProteusJsMutators({ MuirProteusJsNumericLiteral: true });

export default config;
