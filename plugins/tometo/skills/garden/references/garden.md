# The garden in the repository

Read when opening or syncing the garden, or when making or cleaning up a bed for a tend pass.

The garden lives in the repository it gardens: refs under `refs/tometo/` and `refs/tometo-local/`, the `tometo.writer`
setting, a `/.claude/worktrees/` line in `info/exclude`, and, for a tend pass, a worktree
`.claude/worktrees/tometo-<class>` on branch `tometo/tend/<class>`. The scripts never touch the checkout's own
branches, `HEAD`, index or files. Other agents may be working in the checkout around the clock; the
garden's refs are out of their way, and the `tometo` prefix names everything the garden adds that they can see.

```text
<repo>/                                    the repository's main checkout (the `checkout` the scripts print)
  refs/tometo/log                          (git ref) the weeds queue (scripts/weeds.ts): its commits hold garden.json
                                           and one file per event
  refs/tometo/census                       (git ref) the garden's census (scripts/census.ts): one commit holding
                                           census.json, and patterns.json when the census used extra patterns
  refs/heads/tometo/beds/<class>           (branch, on `origin`) a tended close's bed, shared for review
  refs/tometo-local/pending/<sha>          (git ref) a census taken at <sha> and not yet recorded
  refs/tometo-local/shared/                (git refs) what the last sync fetched of origin's refs/tometo/: log, census
  refs/tometo-local/shared-beds/<class>    (git ref) what the last sync fetched of origin's tometo/beds/<class>, the
                                           beds other clones closed
  refs/tometo-local/unpushed/beds/<class>  (git ref) a bed a sync set out to push and did not see land, which the next
                                           sync pushes again
  refs/tometo-local/unreviewed/beds/<class>/{from,to}
                                           (git refs) the range of another clone's commits a bed took that no human
                                           has reviewed; the command bed prints as `clear` deletes them
  refs/tometo-local/guarded/beds/<class>   (git ref) a tip of origin's bed that origin's host guarded when fetched
  refs/tometo-local/checked/beds/<class>   (git ref) the tip of origin's bed the last answer of origin's host was for
  refs/heads/tometo/tend/<class>           a tend pass's bed branch
  .claude/worktrees/tometo-<class>/        a tend pass's bed: a worktree on tometo/tend/<class>
  .tometo/patterns.json                    optional: this repository's own census patterns; each census the garden
                                           records holds a copy, pushed to `origin` as it is
```

The `refs/tometo/` refs are shared with `origin`; the `refs/tometo-local/` refs stay on this machine. The census is
its own commit with no parent. Bed branches (`tometo/tend/<class>`) start from the base branch and carry one proposed
change each. A tended close shares its bed on `origin` as the branch `tometo/beds/<class>`, so the host's branch rules
apply to it. A human lands a bed by merging `tometo/tend/<class>`, or, in another clone, `origin/tometo/beds/<class>`,
the way the repository lands work.

A sync shares two refs, the garden log and the census: `garden.ts open` and `garden.ts sync` fetch `origin`'s
`refs/tometo/log` and `refs/tometo/census` into `refs/tometo-local/shared/`, merge the log with this clone's own log,
settle the census (below), and push both back to `origin` in one atomic push. The fetch writes no `FETCH_HEAD` and
fetches no tags, so a garden sync leaves nothing for the user's next `git merge FETCH_HEAD` or `git pull`, and the
push names no ref outside `refs/tometo/`. They read `origin`'s URLs on every run (`git remote -v`: its fetch and push
URLs, as `git remote get-url origin` and its `--push` give them). An `origin` kept only in the legacy `.git/remotes`
or `.git/branches` files, or with no `remote.origin.url`, reads as no `origin`. Under `transfer.credentialsInUrl=die`
an `origin` whose URL holds a password keeps the garden local, as does any `origin` under a value git does not know,
as `git remote get-url` refuses them. `git config tometo.share false` keeps the garden local. Events are never edited
or deleted, so the merge is the union of both logs' event files: the commit takes this clone's log and adds the shared
log's files. A file both logs hold with different content keeps the shared content and is reported as a conflict; a
shared file that is not an event file (`events/<xx>/<uuid>.json`) or `garden.json` is not copied, and `garden.ts sync`
names it on stderr. A shared log in a format other than this version's stops the sync with exit 2, naming both
formats; one that is not a commit holding `garden.json` stops it with exit 2 too, saying to delete or fix it on
`origin`. Because every clone holds the whole log, a clone made again, or one whose remote ref was deleted, gets the
log back on its next sync.

After the log lands, a sync pushes beds in a push of their own, one ref per bed, so a bed `origin` refuses holds back
neither the log nor another bed. For each class, the latest tended close in the merged log names the bed: the sync
pushes `tometo/tend/<class>` as `refs/heads/tometo/beds/<class>` when that branch's commit is the close's, and either `origin`'s
bed is an ancestor of it or `origin` has no bed of the class and either the close is shared by this very sync or an
earlier sync set out to push that commit and did not see it land. The sync picks the beds before it pushes the log and
marks each one it will push until it sees that bed land, in its own push's result or in a later sync's fetch of
`origin`'s beds, so a sync that ends after its log lands (a push that timed out, a process stopped) leaves the bed to
the next sync. A bed that does not descend from `origin`'s is named on stderr and kept here, and the log still
syncs. So is a bed `origin` refuses or whose push fails, with git's reason
(`timed out` for a push that took longer than a minute), and the next sync pushes it again. The only commits a bed may
bring `origin` are its own, made in the bed: a bed that would bring any commit something outside the garden holds (a
base on an unpushed branch, a tag, a reflog entry, a stash, another worktree's `HEAD` or another remote's branch) stays
here and is named too. So is every bed while a `HEAD` here is on a branch with no commit yet and keeps a reflog,
which git refuses to read. So is a bed whose commits add a line, or hold a message, with this machine's home folder or the
checkout's path in it, spelled as the event check below reads them; merges and files git reads as binary count. A bed
ref deleted on `origin` after a sync saw it there (in its push report or a later fetch) stays deleted.

Right after its fetch, a sync asks GitHub's public API once for each new tip of origin's `tometo/beds/<class>` (with
no token, sending the owner, the repository and the class; any other host is not asked) whether active `creation`
and `update` rules guard the branch, an `update` rule that allows fetch and merge not counting. It records a guarded
tip in `refs/tometo-local/guarded/beds/<class>` and the tip it asked about in `refs/tometo-local/checked/beds/<class>`.
A failed or unclear answer, such as the 404 a private repository gives, counts as not guarded for that tip until
origin's bed moves (`git update-ref -d refs/tometo-local/checked/beds/<class>` makes the next sync ask again); a branch
under `tometo/beds/` that names no class is not asked about. The answer says which rules apply now, not who pushed the
tip: an actor the rules let bypass them, or a push made before they were in force, reads as guarded.

A census is shared only while a branch fetched from `origin` (`refs/remotes/origin/*`) holds its base commit.
Otherwise it stays here, and `garden.ts` says so on stderr; a later sync, once that commit is pushed and fetched, shares
it. A `refs/tometo/census` that is not a census is never shared: it stays here, and `garden.ts` says so on stderr with the
command that deletes it, after which the next tick records a new census.

The garden log's and the census's commits are authored and committed as `tometo <>`, with no one's name or address,
unless the repository's git config, in any scope, sets both `tometo.name` and `tometo.email`: then those are the author
and committer. With only one of the two set, the commits keep `tometo <>`. A value that holds a line break, `<` or `>`
stops every write to the log and the census with an error naming the setting. Those commits carry the time they are
made, in UTC, whatever `GIT_AUTHOR_DATE` and `GIT_COMMITTER_DATE` say, so no shared commit names the machine's time
zone. Bed commits are code for review and carry the identity of whoever commits them, the repository's own.

The queue is as public as the repository: whoever can read `origin` can read every event. So paths in events are
repository-relative, and `weeds.ts` refuses, with exit 2, an event whose text holds this machine's home folder (also in
the short form its temp folder starts with on Windows), its temp folder unless every user shares it (`/tmp`, `/var/tmp`)
or the checkout's path, in any letter case, with either slash or doubled backslashes (as JSON escapes them), and with a drive
written as Git Bash, WSL or Cygwin write it (`/d/...`, `/mnt/d/...`, `/cygdrive/d/...`). Beyond events, only a bed is
checked (above): a census holds `.tometo/patterns.json` byte for byte, and `origin` gets the same copy.

In CI, the garden is the job's own clone and lasts one job: its refs and the beds go with the runner. Events or a census
a run has not shared by its end are gone, and the next run reads the same commits again, because the shared census did
not move. The scripts read `origin`'s URL on every sync, so a token the CI job put in that URL reaches the sync with no
copy kept. `origin` is what every machine and every CI run share.

Claims decide who tends a class. A sync that shares a claim of this writer's checks it against `origin`'s log: when
another writer's claim of the class came first, it gives the claim back with a release, pushed in the same sync; a
`garden.ts` command's sync (`open`, `sync` or `bed`) names the class and the holder on stderr. `weeds.ts claim` prints
the same lines, and the census notes `garden.ts` prints, for its first sync; `close`, `close-class` and `release` for
their last. `weeds.ts close-class` and `garden.ts bed` share one precondition:
each syncs first and acts only when that sync is `synced` or `local` and this writer then holds a live claim of the
class; otherwise each exits 1 and changes nothing. `close --id` needs no claim, and exits 1, closing nothing, while
another writer holds a claim of the weed's class; when its first sync is not `synced` or `local`, it closes and says
`planned <state>` on stderr. Each `weeds.ts` command takes only the flags its usage lists, and exits 2 on any
other and on a flag given twice, except `--where` of `add` and `--check` of `close-class`; `close` names its weed
with `--id`, never `--class`, and `close-class` the reverse, and a blank `--id` exits 2 too.

A claim's `until` is six hours after its writer's clock. A reader counts the claim live while `until` is ahead of its
own clock by at most seven hours, which allows one hour of clock skew between machines. A claim from a writer whose
clock runs more than an hour ahead of a reader's holds nothing for that reader, so that writer holds its claims only
in its own replay.

The census is decided by the ancestry of its base commit. A sync takes the shared census over this clone's unless this
clone's census is of a commit that descends from the shared one's; a shared census that is not a census is left out,
named on stderr, and replaced by the next census pushed. `sync --census <sha>` then records the census `census.ts`
took at `<sha>`, unless the garden's census is of `<sha>` or a commit that descends from it: then another run already
read past it, and the taken census is dropped. With no census of `<sha>` taken, it exits 1 and records, seeds and shares
nothing, unless the garden's census is of `<sha>` or a commit that descends from it: a garden with no census, with one
that is not a census, or with one of an earlier or unrelated commit exits 1. A record that another sync beat keeps the
taken census pending, said on stderr, for the next sync to record. A push that loses the shared census to another clone
fetches again and decides again.

## Open, sync

`scripts/garden.ts` does all of the garden's git work. Run it from the repository's checkout or any of its worktrees, a
bed included: it always uses the garden of the main checkout.

- `garden.ts open [--base <branch>]` plants the garden on first use: `refs/tometo/log` holding only `garden.json` (the
  format of its events), and a random writer id in the repository's `tometo.writer` setting. It adds
  `/.claude/worktrees/` to the repository's `info/exclude` unless the repository's ignore rules already hide that
  folder, so the beds never show in `git status`. While the repository's root `.gitignore` does not hide the folder,
  it says on stderr to add `/.claude/worktrees/` there, as tools such as Prettier read only that file, or that a
  `.gitignore` lets the folder back in. When a nested `.gitignore` hides the folder too, git names that rule, so the
  note shows though the root one already hides it. When `.claude` or `.claude/worktrees` is a symbolic link, git lists
  nothing behind it, so `open` writes no line and says nothing. On later runs it plants only what is missing and
  leaves the rest as it is.
  Then it syncs the garden log once, with no wait, which also pushes events a run appended but never shared. It
  prints JSON with `checkout` (the main checkout), `created` (whether this run planted the log), `base`, `seeded` (whether
  the queue holds the event a seed pass records, after the sync) and `shared` (the share state, below), plus `reason`
  (git's message) when there is one.
- `garden.ts sync [--census <sha> [--seeded]]` syncs the garden log and census, trying up to five times. With `--census`,
  it records the census `census.ts` took at `<sha>` (above), and records it even when the sync shares nothing (a `local`
  or `offline` garden). `--seeded` also appends the event that marks the garden seeded, once, but only when each line
  of that census's seed list is queued (the queue holds an add of its class at each of its paths) or declined; otherwise
  it records nothing and names each line left on stderr, `garden: seed line neither queued nor declined: <line>`. It
  prints JSON with `shared` and `events` (how many of this clone's events the push shared), plus `reason` (git's
  message) when there is one and `conflicts` (the files whose shared content it kept) when there are any. It exits 0 in
  every share state, 1 when `--census` has no census to record (above) or a seed line is left, and 2 when the repository
  has no garden yet (run `open` first), when `<sha>` is not a full commit id, or when `--seeded` comes without
  `--census`.

The share states:

- `local`: the repository has no `origin`, or sets `tometo.share` to false. Nothing was fetched or pushed.
- `synced`: this clone's log and `origin`'s are the same.
- `offline`: the fetch or the push did not reach `origin` (no network, no access, a URL that asks for credentials, a
  server error), or took longer than a minute; `reason` says which. This clone's events stay here.
- `read-only`: the fetch worked but `origin` declined to update a ref the push named, for a reason other than another
  push landing first; `reason` gives git's message, such as what a server hook said.
- `behind`: every try lost the race to another push, or to another sync in this clone. This clone's events stay here
  and the next run pushes them. `reason` says what the last try lost: `<ref>: <git's summary>` for a ref another push
  moved first, `another sync in this repository moved the census first`, or git's message when it could not lock a ref the
  fetch writes; a lock a killed run left in `.git/refs/tometo-local/shared/` reads that way on every run until it is
  deleted.

Fetch and push never ask for a password or wait for input: a URL that needs credentials git cannot find is `offline`.
For an SSH `origin`, ssh runs with `BatchMode=yes`, so a key that needs a passphrase no agent holds, or a host key not
yet known, is `offline` too; a user who set their own ssh command keeps it as it is, taken in git's order:
`GIT_SSH_COMMAND`, then `core.sshCommand`, then `GIT_SSH`. A try that another push or sync beat waits 1, 2, 4 and 8
seconds (give or take half) before the next try.

Every git command that writes for the garden runs none of the user's git hooks and signs nothing: a hook or a signing
passphrase would stop a tick that runs unattended.

`census.ts --rev <base>` reads the garden's census and writes the census it takes to `refs/tometo-local/pending/<sha>`
when it differs from the garden's census in more than the time it was taken; `sync --census <sha>` records it. A change
to `.tometo/patterns.json` that leaves the census as it was is shared with the next census at a new commit, which
carries the new patterns. A `refs/tometo/census` that is not a census stops it with exit 2, naming the command that
deletes it. A run that exits 2 writes no pending census. `weeds.ts` appends events to `refs/tometo/log` with git
plumbing only: a commit per command, moved onto the ref only if no other run moved it first, so two runs on one machine
both land. An entry in the log it cannot read (an event file that is not JSON, an event the scripts would not write, an
object the repository lacks, a submodule entry) is skipped and named on stderr with the reason. Among the events the
scripts would not write: one with no `uuid`, `clock` or `at`, whose `uuid` is not its file name, or whose `clock` is
past the count of the log's entries (a writer's clock is one past the highest it read); one of an unknown
`op`, of a class that is not a kebab-case class id, or with a line break or control character in a field the scripts
print; an add whose id is not the weed id of its class, `where` and source, whose layer is not 1 to 6, whose `where` is
blank or whose source names no kind; a close whose `ids` list is empty or holds something other than a weed id, whose
`by` or check is blank, or a tended close whose `by` names no `tometo/<class>@<commit>` of its own class; a claim whose
`until` is not a date or ends more than six hours after it was taken; a release whose `claim` is not a UUID; and a seed
of anything but a full commit id. The first fault an event has is the reason named. A close ends only the weeds of its
own class. A `garden.json` in a newer format stops it with exit 2 (update tometo); one that is missing, is not JSON or
names no format stops it with exit 2, naming the file.

## The base branch

The base is the branch work lands on. `garden.ts open` takes, in order: the `--base` argument; the `rev` recorded in the
garden's census (stored without `origin/`, so each clone finds the branch its own way), when it names a branch the
repository or `origin` has, so a census taken with `--base HEAD` or a commit id moves no other clone's base; the
repository's default branch (`origin/HEAD`); `main` when that branch exists; else `master`. A repository cloned from a
local path is the exception: its `origin/HEAD` names whatever the source had checked out when it was cloned, often a
feature or milestone branch in flight, so `open` passes over it for `main` or `master`.

A branch that only `origin` has (a clone whose checkout is a milestone branch often has `main` only as `origin/main`) is
reported as `origin/<name>`, and every later command reads that ref. A base that resolves to no commit, or whose name
holds a character a shell would expand (anything but letters, digits and `._/+@-`), stops `open` with exit 2 before it
plants anything.

## Beds (tend passes only)

A garden tick never runs anything in this section or the next. A tend pass makes its bed with `garden.ts`. Below,
`<checkout>` is the repository's main checkout and `<bed>` is `<checkout>/.claude/worktrees/tometo-<class>`, both full
paths.

`garden.ts bed --class <class> --base <base>` takes the base by the name `garden.ts open` reported (`main`, or `origin/main`
when only the repository's remote has it). It first syncs the garden log once, as `open` does, and goes on only while
this clone holds a live claim of the class in the merged log (`weeds.ts claim`; a `local` garden claims locally). It
exits 1, before it changes anything, when `user.name` or `user.email` is not set (`garden: bed: set user.name and
user.email ...`: git would make the bed's commits an identity from the machine's login and host name), when the sync
is `offline`, `read-only` or `behind`
(`garden: bed: cannot check the claim of <class>: <state> (<reason>)`), when this clone holds no claim of the class or its
claim expired (`garden: bed: this clone holds no claim of <class>; run weeds claim --class <class>`), and when another
writer holds it (`garden: bed: <class> is claimed by <holder> until <time>`). It adds the worktree `<bed>` on branch
`tometo/tend/<class>`: at `origin`'s bed of the class when another clone shared one
(`refs/tometo-local/shared-beds/<class>`),
with the base merged into it, else at the base's commit. Run again on a bed that exists, it keeps the bed's work, merges
`origin`'s bed of the class in first when there is one, then the base, so weeds that landed on the base since the bed
was made are in the bed too; when the bed's folder is gone but its branch is not, it adds the folder again from the
branch, with the work committed there, before the merge. The merge commit runs no git hooks and is not signed. It prints
JSON with `bed`, `branch`, `start`, `created`, `run`, `tool`, `back` and `deps`, `install` when `deps` is `install`,
and `taken` and `clear` while the bed holds taken commits: `taken` is their range, `<from>..<to>`, from where they part
from this clone's own to the last of origin's tips the bed took, and `clear` the command a human runs once they have
reviewed it. `bed` records both ends under `refs/tometo-local/unreviewed/beds/<class>/` before it merges, so a failed
run, a stopped pass, origin's bed deleted, or this clone's own bed shared back loses none of them, and names the range
on every run until `clear` runs; a new bed drops an old record. When no range is recorded yet and origin's bed is at a
tip the last sync found guarded (the paragraph above that starts "Right after its fetch" says how a sync asks GitHub), `bed` records nothing and prints `trusted: true` in place of `taken`
and `clear`. It exits 2, merging nothing, when origin's bed no
longer holds commits it took that no human reviewed (rewritten, or a squash-landed bed shared anew). One range cannot
leave out this clone's commits that another clone tended on top of: when two clones take turns on a class with no
`clear` between, the range shows this clone's commits too, and the gate may stop for them. The range also shows base
changes the other clone merged in after this clone last merged the base; tend judges only the files that also differ
from the base at the range's end.
`run` and `tool` run a package script and a tool in the bed from the checkout, for the bed's package manager; `back`
returns to the checkout after a `tool` form that starts with `cd`. `start` is the base's commit, written `<start>`
below, so `git diff <start>` shows the bed's own change. `bed` exits 2 on a class that is not a kebab-case class id;
when a merge is already in progress in a bed that exists (it is left alone; finish or abort it, then run `bed` again);
when the base, or `origin`'s bed, conflicts with the bed's commits (the bed is left as it was and the message names it;
a new bed made at `origin`'s bed whose base merge conflicts stays at `origin`'s bed, and a rerun reports the same
conflict until it is merged by hand in the bed); when git refuses the merge before it starts, such as over a change to
a file the bed holds uncommitted or untracked work in (the message names the bed and gives git's reason; the work is
kept); on a base that is not a plain branch name or commit (one that starts with `-`, or holds characters such as `~`,
`^` or `:`); on a base that names no commit in the repository; when `garden.ts open` has not planted the garden; when
something other than the worktree of `tometo/tend/<class>` is at `<bed>`, such as a file or a folder left from an earlier
bed (the message names it; move it aside and run `bed` again); and when it must read a bed `package.json` that is not
valid JSON (the message names the file).

`deps` says how the bed gets its Node.js dependencies:

- `linked`: the bed's `node_modules` is a link to the checkout's. `bed` makes the link when three things hold:
  - the checkout has a `node_modules`;
  - the bed's `package-lock.json`, `pnpm-lock.yaml` or `yarn.lock` is a plain file, not a link, with the same bytes as
    the checkout's;
  - the bed needs no install of its own: its `package.json`, a plain file and not a link, declares no `workspaces` and
    no script that npm or pnpm runs for the package itself on an install (`pnpm:devPreinstall`, `preinstall`,
    `install`, `postinstall`, `prepublish`, `preprepare`, `prepare`, `postprepare`, `predependencies`, `dependencies`
    or `postdependencies`), and it has no `pnpm-workspace.yaml`.

  A workspace package resolves through a linked `node_modules` to the repository's checkout, so the bed would test the
  other checkout's code. A link skips what an install script does, such as filling a nested `node_modules`. On a bed
  that exists, the link stays only while the same three things still hold; when one no longer does (the merged base
  changed the lockfile, say), `bed` removes the link (never the checkout's folder) and reports the bed as if it had
  never been linked: `install`, `installed` for a Yarn Plug'n'Play bed, or `none` when the base dropped its
  `package.json`.

- `install`: run the command `bed` prints as `install`. It installs with the package manager of the bed's lockfile,
  pointed at the bed: `npm --prefix '<bed>' ci`, `pnpm -C '<bed>' install --frozen-lockfile` or
  `yarn --cwd '<bed>' install --frozen-lockfile`; with no lockfile, `npm --prefix '<bed>' install`. The bed path is in
  single quotes, with each `'` in it written `'\''`, so a POSIX shell expands nothing in it. Yarn 1 refuses to
  change the lockfile only under `--frozen-lockfile`, and Yarn 4 still takes that flag, with a deprecation notice.
- `installed`: the bed already has its own install, a `node_modules` folder or the `.pnp.cjs` file of a Yarn Plug'n'Play
  install.
- `none`: the bed has no `package.json`.

When a linked bed changes its dependencies, stop any process a check left running in the bed (`npx nx daemon --stop` for
Nx), remove the link (`rm "<bed>/node_modules"`, no `-r`; on Windows `cmd //c rmdir "<bed>\node_modules"`), then install
with the command for the bed's lockfile above. Cleanup below is for the human who lands or drops the bed. Never run an
install through a link: it rewrites the repository's own `node_modules`. Tools that cache under `node_modules`, such as
`node_modules/.cache`, write those caches through the link into the checkout's folder.

## Cleanup

A bed stays until its branch is merged into the base or a human drops it. Stop any process a check left running in the
bed, such as Nx's daemon: on Windows git cannot move or remove a folder a process holds open. Remove the bed with:
remove a linked `node_modules` first with the command above (never a recursive delete, which empties the checkout's), then
`git worktree remove "<bed>"`, then `git branch -D tometo/tend/<class>` only once the change has landed:
`git merge-base --is-ancestor tometo/tend/<class> <base>` exits 0, or the base holds a commit that carries the same
change. Once it has landed, delete its shared copy on `origin` too: `git push origin --delete tometo/beds/<class>`; no sync
pushes it back. Deleting the garden's refs loses the queue events this clone never shared (a `local` garden shares none
of them); the next `garden.ts open` brings back the rest from `origin`.

Two sessions looping on one repository, in one clone or in clones on different machines, both land their queue events;
the census they record is the one of the later base commit. Claims decide which of them tends a class: the earliest live
claim on `origin` wins, and the other gives its claim back.
