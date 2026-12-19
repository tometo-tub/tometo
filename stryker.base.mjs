// @ts-check
// Options every Stryker config here shares. Each config installs its own mutators: production code gets the Node.js
// and numeric-literal mutators of @muirjs/proteus-node and @muirjs/proteus-js beside Stryker's own, test code the
// assertion mutators of @muirjs/proteus-node-test in place of Stryker's own. This module installs none, since a
// mutator installed here would stay on in the test-code configs.
import { strykerRun } from './tools/mutation-groups.ts';

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const base = {
  // The node:test runner of @muirjs/siryn-node-test runs per mutant only the tests that cover it.
  appendPlugins: ['@muirjs/siryn-node-test'],
  testRunner: 'muir-siryn-node-test',
  coverageAnalysis: 'perTest',
  checkers: ['typescript'],
  // Grouped checks miss compile errors now and then, and with a break of 100 a missed one fails the run.
  typescriptChecker: { prioritizePerformanceOverAccuracy: false },
  // The progress reporter prints nothing without a terminal, as in CI.
  reporters: ['clear-text', process.env.CI ? 'progress-append-only' : 'progress', 'html'],
  // Eval workspaces, Claude Code worktrees, Nx's cache and old reports stay out of the sandbox.
  ignorePatterns: ['/.claude', '/.nx', '/.scratch', '/reports'],
};

// The options of a run over the group the MUTATE environment variable names; tools/mutation-groups.ts owns the groups.
/**
 * @param {import('./tools/mutation-groups.ts').Project} project
 * @param {import('./tools/mutation-groups.ts').Kind} kind
 * @returns {import('@stryker-mutator/api/core').PartialStrykerOptions}
 */
export function strykerConfig(project, kind) {
  const run = strykerRun(project, kind, process.env.MUTATE);

  return {
    ...base,
    ...run,
    muirSirynNodeTest: { testFiles: [...run.muirSirynNodeTest.testFiles] },
    mutate: [...run.mutate],
  };
}
