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
  and commit messages, and not the words a term lists under _Avoid_.
- `docs/adr/` records the decisions a later reader would otherwise undo, one numbered file each. Read the ADRs that
  cover what you change.
- Read `references/glossary-and-adrs.md` when a change adds, renames, redefines or retires a word users or agents read
  (a status, a label, a close kind, a step) or edits `GLOSSARY.md`, and when it makes a decision that is hard to
  reverse or changes what an ADR decides.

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
changes with StrykerJS. Read `references/mutation-testing.md` before running Stryker or when a mutate job times out.

Keep `npm run check` passing: type-check, lint, every test with the hygiene checks, the plugin's lockfile check and
Prettier.

## Versioning and commits

- `plugins/tometo/CHANGELOG.md` defines the public interface. Pick each Conventional Commit type by its
  SemVer effect on that interface.
- Put a version bump and its CHANGELOG entry in their own commit, apart from the changes they describe.
- Commit as the public maintainer identity; `tools/hygiene.test.ts` checks it.
- Land every change on `main` through a pull request; the ruleset on `main` refuses a direct push. It also requires
  the `check-passed` and `mutate-passed` jobs, Nx Cloud CI (`.nx/pipelines/ci.yaml`) and CodeQL to pass first. Renaming either job leaves pull requests
  waiting for a check that never reports, so a pull request that renames one asks Lars to update the `main` ruleset
  (repository Settings > Rules) to the new name.
