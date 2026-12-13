# Agent instructions

This repository is the `tometo` Claude Code plugin marketplace. The plugin lives in `plugins/tometo/`;
everything else (`tools/`, `package.json`, the lint and type configs) is maintainer tooling and does not ship.

## The plugin stands alone

Shipped files name none of the maintainer's own plugins or skills; `tools/hygiene.test.ts` lists the names it
rejects. Describe an idea in its own words instead of pointing at another tool. Credit people, not tools.

## Public repositories

The plugin must be safe in open-source repositories. Everything the garden shares (`refs/tometo/*` on `origin`) is
readable by anyone who can read the repository, and its events are never removed: put no hostname, local path, user
name or email, or other machine or personal data into an event, a census, a garden commit or a shared bed, unless the
user configured it (`tometo.name` and `tometo.email` name the garden's commits).

## Words and decisions

- `GLOSSARY.md` defines the plugin's words (weed, bed, regrown, one-off and the rest). Use them in code, docs, tests
  and commit messages, and not the words a term lists under _Avoid_. Change a term in the same commit as the change
  that needs it. The glossary defines words only; behaviour belongs in the skills' docs and the CHANGELOG.
- `docs/adr/` records the decisions that are hard to reverse, surprising without context and the result of a real
  trade-off, one numbered file each. Read the ADRs that cover what you change; when a change reverses one, add an
  update to it or a new ADR that supersedes it.
- `references/glossary-and-adrs.md` says when each of them changes and how to write the change.

## Skills and agents

- No skill sets `disable-model-invocation: true`. In Claude Code it also makes the Skill tool refuse the skill,
  stops `skills:` preloading, and keeps `/loop` and autonomous sessions from running it.
- Name plugin agents with the plugin prefix wherever a caller names them (`agent: tometo:gardener`,
  `subagent_type: "tometo:gardener"`). A bare name silently falls back to the default agent in a skill's
  `agent:` field, and fails in an Agent call.
- Point at bundled files with `${CLAUDE_SKILL_DIR}` inside a skill and `${CLAUDE_PLUGIN_ROOT}` across skills.
- Verify a change to a skill or agent with a real run (`claude -p --plugin-dir ./plugins/tometo`) on Sonnet
  and Opus. Judge from the subagent's transcript what it received, not from the model's answer. Compare a change to
  the text the seed or tend pass follows with the text before it through the `tometo-evals` project skill, and
  a description change through `tometo-triggers`.

## Scripts

The scripts under `plugins/tometo/skills/*/scripts/` are TypeScript in erasable syntax that Node.js 22.18+
runs directly, with no build step. They may import npm packages that `plugins/tometo/package.json` lists at an
exact version, with the npm-written `package-lock.json` beside it to match: Claude Code installs a marketplace
plugin's packages from those two files when it installs or updates the plugin. When the two disagree it installs
nothing, and the scripts fail when they import a package.

- Add, bump or remove a package of the plugin in its folder only, and commit both files:
  `npm install <pkg>@<version> --save-exact --prefix plugins/tometo` or
  `npm uninstall <pkg> --prefix plugins/tometo`. A test-only or tooling package goes to the root:
  `npm install -D -E <pkg>`.
- The tests, Stryker and `claude --plugin-dir` all run on the plugin's own `node_modules`, and `--plugin-dir`
  installs nothing. `npm ci` at the root fills it through the root `postinstall` script; `npm install <pkg>` at the
  root skips that step, so run `npm ci` after it.
- Run Nx as `npm exec -- nx`. A local Nx plugin, `tools/nx/claude-plugin.ts`, infers the plugin's `test`,
  `lockfile`, `mutate`, `mutate-<name>` and `mutate-test-code` targets and adds its lockfile's packages to the
  project graph, which `@nx/dependency-checks` reads (ADR 0005). Nx keeps the edges that plugin drew until the files
  they come from change, so after changing the plugin run `npm exec -- nx reset` before `npm run check`.

Develop the scripts test-first, one `node:test` test per red-green-refactor cycle. Give each test its own state from a
setup function it calls (a throwaway git repository for census tests), not shared `before` hooks. Mutation-test the
changes with StrykerJS, and run a heavy mutation test in CI, not on your machine:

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
  `gh workflow run mutate.yml -f ref=<ref> [-f project=<tometo|tools>] [-f mutate=<group>] [-f full=true]` runs it
  on any ref (`full` ignores cached results). A group is a plugin script's name before its first hyphen, a spec's
  module (`store-sync` for `store-sync.test.ts`) or a module of `tools/evals`. Each job uploads its HTML report.
- `tools/mutate-shards.ts` splits each group into line ranges that one 15-minute job finishes. When a job times out,
  lower the lines for the group's name before its first hyphen (`store` for `store-sync`) in the `code` entry of
  `chunkLines` for a script or eval module, or the `test-code` entry for a spec, adding the name to its `groups` if
  it is missing. A run takes at most 256 jobs and the planner refuses more, so past that, raise a chunk elsewhere or
  split the workflow by project.

Keep `npm run check` passing: type-check, lint, every test with the hygiene checks, the plugin's lockfile check and
Prettier.

## Versioning and commits

- `plugins/tometo/CHANGELOG.md` defines the public interface. Pick each Conventional Commit type by its
  SemVer effect on that interface.
- Put a version bump and its CHANGELOG entry in their own commit, apart from the changes they describe.
- Commit as the public maintainer identity; `tools/hygiene.test.ts` checks it.
