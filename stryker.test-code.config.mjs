// @ts-check
// Mutation testing for the plugin's specs with the mutators of @muirjs/proteus-node-test (its README lists them):
// each mutant weakens an assertion, and a test must fail for it. One spec at a time, named by its module, or all:
//   MUTATE=store-sync npm exec -- nx mutate-test-code tometo      (unset, MUTATE takes every spec)
// The mutated spec is also the spec the runner runs, so the test that holds a mutant runs it.
import { muirProteusNodeTestMutators } from '@muirjs/proteus-node-test';
import { strykerConfig } from './stryker.base.mjs';

const config = strykerConfig('tometo', 'test-code');

// Removes Stryker's own mutators and installs the assertion mutators.
await muirProteusNodeTestMutators();

export default config;
