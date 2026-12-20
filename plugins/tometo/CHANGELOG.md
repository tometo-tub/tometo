# Changelog

This plugin uses [Semantic Versioning](https://semver.org/). Its public interface is: the plugin name; the skill
names and their slash commands; the agent name; who may invoke each skill; the arguments each skill takes; the
garden's layout in the repository (the `refs/tometo-local/pending/<sha>` and
`refs/tometo-local/unpushed/beds/<class>` refs, `.tometo/patterns.json`, the `tometo/tend/<class>` bed branches and
their worktrees at `.claude/worktrees/tometo-<class>`); the `refs/tometo/log` and `refs/tometo/census` refs and the
`tometo/beds/<class>` branches the garden shares on the repository's `origin`, and the `tometo.share`,
`tometo.name` and `tometo.email` settings; the formats of the event files and `garden.json` in `refs/tometo/log`, of
`census.json` and `patterns.json` in `refs/tometo/census`, and of `.tometo/patterns.json`; and the class ids a queue
may hold. A change that makes an existing garden, queue or census unreadable is a major change.

## 0.1.0 (unreleased)

First release. The scripts use one npm package, Zod, which Claude Code installs with the plugin.

- `garden` skill (`/tometo:garden [--base <branch>]`): one tick over the repository, recorded in
  the repository's own garden refs under `refs/tometo/`, which no checkout shows. The repository's branches, index
  and files stay as they were, and nothing is cloned beside it.
  - Watch: counts the hits of each census pattern on the base branch, reads what landed since the last tick (the
    diffs of the newest 200 commits, chosen smallest first up to 400,000 characters), and queues each weed with its
    evidence. A weed of a class a tend pass closed is queued as `regrown`, naming the bed and the check that should
    have held it.
  - Seed: the first tick seeds the queue from the census, the repository's records and its history (up to 72,000
    characters of the newest 20 commits' diffs, and the report counts the commits left unread, names the classes a
    clean-up removed that nothing now rejects, and says what the pass left undone; `diffs.ts <commit>` reads a commit the
    pass is pointed at from its parent). A seed pass
    marks the queue seeded, so no other clone seeds again, and is recorded only once each file of each line of the
    seed list is queued or declined (`weeds.ts decline`, which keeps the weed out of the queue for good; without
    `--where` it declines every pattern line of the class not yet queued or declined, and a duplicate name's files
    are declined one at a time, each on two or more whole words its file, or the record `--in` names, holds at the
    census's commit). `weeds.ts lines --class <class>` prints the seed lines of a census pattern's class with the hits the
    census holds for each, and last `read <class> <token>`; a decline of such a class takes that token as `--read`,
    and is refused without it or with a token from another census. `lines` refuses duplicate-function, and a class
    with no line on the seed list; a duplicate-function decline refuses `--read`. Duplicate names count only module-scope
    definitions, outside test files and `.d.ts` declarations.
    `weeds.ts add` takes `--source census:seed`, and `decline` records its weed with it, only for a weed on a line of
    the seed list; `add` takes `--where` once per weed, so the files of one duplicate name are queued in one call. A
    path given as `./a` or `a//b` is recorded as `a` or `a/b`, so those spellings make one weed; a path must be
    repository-relative both as given and in that form, with `\` read as `/` (`.\d:\a` is refused). Every other
    `weeds.ts` flag goes once, except `--check` of `close-class`: given twice, it is refused (exit 2), not read as its
    last value.
  - Planting commit: `diffs.ts planted <commit> <path>:<line>` prints `commit:<short sha>` of the commit that planted
    a line as it is at `<commit>` (a commit or a branch), for `weeds.ts add --source`: git blame of that line, where a
    change to its whitespace or a move within its file plants nothing, so no hit's text goes into a shell command. A
    tick and a tend pass find a weed's planting commit with it.
  - Census patterns: the bundled patterns, extended or overridden by id in the checkout's `.tometo/patterns.json`,
    which the census prints as `repository pattern <id>: <regex>` lines. A
    pattern without `paths` searches the JavaScript and TypeScript source files (`.ts`, `.tsx`, `.mts`, `.cts`,
    `.js`, `.jsx`, `.mjs`, `.cjs`).
  - Share: the queue (`refs/tometo/log`) and the census (`refs/tometo/census`) are shared through the repository's
    `origin`. No ref outside `refs/tometo/` and the `tometo/beds/` branches is pushed. `git config tometo.share false` keeps the garden local.
    An event in the queue that the scripts would not write, such as an add whose id does not match its class,
    `where` (line included) and source, is skipped and named on stderr, and a close ends only the weeds of its own
    class. A sync names on stderr what it left out, kept local or gave back (a shared census that is not one, a
    census of a commit `origin` lacks, a bed `origin` did not take, a claim another writer won): every sync of a
    `garden.ts` command, the first sync of `weeds.ts claim`, and the last sync of `weeds.ts close`, `close-class` and
    `release`.
  - Privacy: events take repository-relative paths only, and an event that holds this machine's paths is refused. A
    bed that holds them, or that would bring `origin` a commit other than its own, stays local, as does every bed
    while a `HEAD` is on a branch with no commit yet and keeps a reflog git cannot read, and a census of a commit no
    branch on `origin` holds. Each census carries the checkout's `.tometo/patterns.json` as
    it is. The garden log's and the census's commits are authored as `tometo <>`, or as `tometo.name` and
    `tometo.email` when both are set, and dated in UTC, so none names the machine's time zone.
  - Permissions: carries its own rules, for reading its own files and running its own scripts and read-only git
    commands. Anything else falls back to your own settings.
  - A `PreToolUse` hook refuses each Bash call of the `gardener` agent that is not one simple command the skill names
    (its scripts, `node --version`, read-only git, the search fallback's file listing), in every permission mode. It
    runs on every Bash call while the plugin is enabled and lets every other agent's calls through.
  - Shared text: a weed's note, a decline's reason and a close's `--keep` or `--one-off` reason are refused past 600
    characters or when they hold a key or
    token of a common shape (GitHub, AWS, OpenAI-style or Slack tokens, a JWT, a PEM private key). A read skips, and
    names, an event whose `clock` is past the number of events the log holds, and a census whose duplicate-function
    names or paths hold a control character is not a census; a census leaves out every file whose path holds one.
- `tend` skill (`/tometo:tend [<class>] [--base <branch>]`): takes one class of queued weeds, adds the
  check that keeps it from growing back, then fixes or baselines every instance.
  - Claim: claims its class first, so no other clone tends it at the same time. A claim lasts six hours, and the
    earliest live claim on `origin` wins. A claim that would end more than six hours after it was taken, or more
    than seven hours after the reader's clock, holds nothing. A claim names its holder by `tometo.name`, else by
    `writer` and the first 8 characters of the clone's random writer id, never by `user.name`.
  - Bed: works in a bed, a worktree of the repository at `.claude/worktrees/tometo-<class>` on branch
    `tometo/tend/<class>`, which `garden.ts open` hides from `git status` with a line in `.git/info/exclude` unless the
    repository's ignore rules already do, and says to add the folder to `.gitignore` while the root `.gitignore`
    does not hide it, or that a `.gitignore` lets it back in. `garden.ts bed` exits 1 while `user.name` or
    `user.email` is not set, so no bed commit carries an identity git made up from the machine's login and host
    name. The bed comes with the checkout's Node.js dependencies linked in or an install command named (npm, pnpm,
    Yarn 1, Yarn 4 or later). `garden.ts bed` also prints `run` and `tool`, the forms that run a package script and a
    tool in the bed from the checkout, `back`, the call back to the checkout, and `taken`, the range of commits from
    the bed another clone shared that no human has reviewed yet, with `clear`, the command that forgets them. The tend
    pass lists their files before any install or check runs, and stops for a human when they leave any file
    different from the base; `bed` names the range on every run until that human runs `clear`, and exits 2 when origin's bed
    no longer holds such commits. When GitHub reported active rules that restrict both creating and updating the
    shared bed's branch for the tip a sync fetched, `bed` prints `trusted` instead and records nothing, and the pass
    does not stop. A class tended again before its bed lands is tended in the same bed.
  - Close: closes the class as tended, one-off or kept. A tended close names the bed and where each of its checks
    lives (`--check` once per check file, each a file the tended bed commit holds, `./a` and `a` recorded once as
    `a`; the event's `check` field joins them with `, `), and shares the bed on `origin` as the branch
    `tometo/beds/<class>`, which the repository's branch rules cover, for a human to land; a bed a sync did not see land (a failed or timed-out
    push, or a sync stopped once its log landed) is pushed again by the next sync. Bed commits carry the identity of
    whoever commits them.
  - Proof: the check is proved on a queued weed in the untouched bed before any fix, and on paved-road code, and a
    tended close holds only the weeds that proof reported or the bed fixed. A weed whose copy stays in the check's
    baseline stays open (`weeds.ts close-class --baselined`), and the close refuses, closing nothing, a baselined
    weed whose file no `--check` file names at the bed commit (by its path from the root, after `./` or `../`, or as
    the end of an absolute path that reaches it through whole folders), a baselined duplicate-function weed whose file
    defines none of its names there, or a held one whose file a `--check` file names and still defines one of them that
    another file of its group defines too (a weed is held once the bed renamed or removed every copy it covers), or
    a duplicate-function bed that gave a file a name another file defines too, which that file did not define where the
    bed forked, so a rename or merge onto a name already taken does not close. A
    duplicate-function weed added on a line with `--census <sha>` records in its add event (`name`) the census name
    that line defines at `<sha>`, so the close knows the name it covers after the file's lines move. A copy is kept only on
    words the repository wrote that say the copy stays, cited by path and line; a function that shares a queued name
    but does another job is renamed, not closed.
  - Stops: a refused command the pass needs ends it, and the pass releases its claim; a refused lookup it can do
    without is named in the report. A tool with no package script runs from the bed's root through `npx --no`, so it
    reads the bed's config and a missing tool fails instead of being downloaded. The README lists the permission
    rules a pass needs in a session that cannot ask.
  - Permissions: carries its own rules for reading the `tend` skill and the `garden` references and for running
    the `garden.ts` and `weeds.ts` scripts.
- `gardener` agent: the fork the `garden` skill runs in. Reads the repository and writes only through the
  garden scripts. Runs on the session's model (`model: inherit`).
- Git reads: on Windows, where starting a git process is slow, each script command reads git objects through one
  long-lived `git cat-file --batch-command` per folder and ends it before the command exits. Other platforms start
  a git process per read. The scripts' own fetches, merges and commits start no auto maintenance
  (`maintenance.auto=false`), as its packing of refs can go unseen by a long-lived reader.
- Search: a tick and a tend pass search with the Grep tool and list files with the Glob tool. On macOS and Linux,
  where Claude Code's native builds have neither tool, they search with `git grep --untracked`, which skips the files
  git ignores, and list files with `find` through Bash (a tend pass searches its bed with `grep`). Claude Code runs
  these as read-only commands without asking unless your permission rules refuse them, so the plugin needs no setup
  on Windows, macOS or Linux.
