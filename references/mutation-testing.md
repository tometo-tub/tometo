# Mutation testing

Run a heavy mutation test in CI, not on your machine:

- Scripts, one at a time: `npm exec -- nx mutate-<name> tometo`, where `<name>` is a script's name before its first
  hyphen, so `mutate-store` takes every `store-*.ts` (the `mutate` target takes every script).
- Specs, one at a time: `MUTATE=<module> npm exec -- nx mutate-test-code tometo` mutates the assertions of
  `<module>.test.ts`, and a test must fail for each.
- The eval tooling: `MUTATE=<module> npm exec -- nx mutate tools` and
  `MUTATE=<module> npm exec -- nx mutate-test-code tools`; they report a score and fail no build.
- Stryker runs the `node:test` runner of `@muirjs/siryn-node-test`, which runs per mutant only the tests that cover
  it. Scripts get the Node.js and numeric-literal mutators of `@muirjs/proteus-node` and `@muirjs/proteus-js` beside
  Stryker's own (`stryker.config.mjs`, `tools/stryker.config.mjs`); specs get those of `@muirjs/proteus-node-test` in
  place of Stryker's own (`stryker.test-code.config.mjs`, `tools/stryker.test-code.config.mjs`). The options all four
  configs share are in `stryker.base.mjs`. A `// Stryker disable` comment names one of these mutators by its Muir
  name, such as `MuirProteusJsNumericLiteral`.
- The `mutate` workflow runs on every push to main and every pull request, for the groups the change reaches, and
  `gh workflow run mutate.yml --ref <branch or tag>` runs it on a pushed branch or tag, with the options
  `-f project=<tometo|tools>`, `-f mutate=<group>` and `-f full=true` (which ignores cached results). A group is a
  plugin script's name before its first hyphen, a spec's module (`store-sync` for `store-sync.test.ts`) or a module of
  `tools/evals`. Each job uploads its HTML report.
- `tools/mutate-shards.ts` splits each group into line ranges that one 15-minute job finishes. When a job times out,
  lower the lines for the group's name before its first hyphen (`store` for `store-sync`) in the `code` entry of
  `chunkLines` for a script or eval module, or the `test-code` entry for a spec, adding the name to its `groups` if
  it is missing. A run takes at most 256 jobs and the planner refuses more, so past that, raise a chunk elsewhere or
  split the workflow by project.
