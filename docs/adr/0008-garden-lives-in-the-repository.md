# The garden lives in the repository it gardens, under names that start with tometo

The plugin uses one repository and no clone beside it. The maintainer's requirement: "the plugin only uses a single
repo. All plugin work should be in worktrees/branches/tags in the very same repo. All branches, tags, worktrees, etc.
managed by the plugin should be prefixed with "tometo-" or "tometo/" for clarity." So the garden's shared refs are
`refs/tometo/*` (the log, the census and the shared beds), the refs that stay on one machine are
`refs/tometo-local/*`, each bed is the branch `tometo/<class>` (since ADR 0009, `tometo/tend/<class>`, and shared
beds are the branches `tometo/beds/<class>`) with its worktree at
`.claude/worktrees/tometo-<class>` in the main checkout, and the census patterns file is `.tometo/patterns.json`.
The scripts write the garden's refs with plumbing only, so the checkout's branch, index and files stay as they were.

## Considered Options

- **A separate clone beside the repository** (ADR 0001). Ruled out by the requirement above.
- **Bed worktrees under `.git/tometo/worktrees`.** Claude Code refuses writes under `.git/`, so a tend pass could not
  edit its bed.
- **Bed worktrees under `.tometo/worktrees`.** A repository's ignore rules do not hide that folder, so tools such as
  Prettier read the beds' files as the checkout's own. `.claude/worktrees/` is where Claude Code keeps its own
  worktrees, and repositories usually ignore it already; where they do not, `garden.ts open` adds `/.claude/worktrees/`
  to `.git/info/exclude`. That line hides the beds from git alone: tools that read only `.gitignore`, such as
  Prettier, still read them, so `open` says to add the folder to `.gitignore` while the root `.gitignore` does not
  hide it.

## Consequences

- Other agents in the repository see the garden: `tometo/*` branches in `git branch`, bed worktrees in
  `git worktree list`, and `refs/tometo/*` in `git for-each-ref`. ADR 0001 avoided this. The prefix names them; it
  does not protect them from another agent's branch or worktree clean-up.
- A bed may bring `origin` only its own commits (ADR 0004). With one object store, a bed's own commits are the ones
  no ref, reflog or worktree HEAD outside the garden holds. Git has no single `rev-list` form for that, so the
  holders are listed one by one and excluded.
- A bed's commits carry the repository's own identity, which a shared bed brings to `origin`. `garden.ts bed` refuses
  while `user.name` or `user.email` is not set, as git would otherwise make one up from the machine's login and host
  name.
- Fetching the garden writes no `FETCH_HEAD` and no tags (`--no-write-fetch-head --no-tags`), so a sync leaves the
  repository's own fetch state as it was.
