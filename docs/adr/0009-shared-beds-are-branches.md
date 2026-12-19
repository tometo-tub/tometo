# Shared beds are branches on origin, and local beds move under tometo/tend

A tended close shares its bed on `origin` as the branch `tometo/beds/<class>` (`refs/heads/tometo/beds/<class>`), not as
the custom ref `refs/tometo/beds/<class>`. The bed branch in each clone moves from `tometo/<class>` to
`tometo/tend/<class>`. The log and the census stay custom refs under `refs/tometo/`, and a sync fetches the shared beds
into `refs/tometo-local/shared-beds/<class>`, apart from the log and census in `refs/tometo-local/shared/`.

The reason is who may write a shared bed. A tend pass runs commits it took from another clone's shared bed, and on a
public repository anyone with write access can push any ref. A host's protection reaches only branches and tags:
GitHub rulesets target `refs/heads/*`, `refs/tags/*` or a push, and a custom ref such as `refs/tometo/beds/*` can be
neither protected nor audited there. As branches, shared beds take the repository's own rules (who may update them,
required reviews, signed commits), and a host can say whether such a rule is in force. The maintainer's ruling,
2026-12-19: "Keep beds under refs/heads/tometo/beds/*".

## Considered Options

- **Keep `refs/tometo/beds/<class>`.** Out of sight in `git branch` and a plain clone, as the log and census are, but
  no host rule can limit who updates it, so every taken commit needs a human.
- **Every garden ref as a branch.** The log and census are force-pushed with lease on every tick and their commits are
  not code; as branches they would fill `git branch` and trip branch rules meant for work. They stay custom refs.
- **Shared beds as `tometo/<class>` beside local beds.** The names clash: a clone's own bed branch and origin's shared
  bed of the class would be the same branch, and a plain `git fetch` would mix them. Local beds move to
  `tometo/tend/<class>`, which cannot clash with `tometo/beds/<class>` because class ids hold no `/`.

## Consequences

- Shared beds show in `git branch -r` and a plain clone's fetch. The `tometo/` prefix names them (ADR 0008).
- A bed's own commits are judged as before: commits on `origin`'s branches are already there, so a shared bed that a
  plain `git fetch` brings to `refs/remotes/origin/tometo/beds/*` adds nothing a bed would bring `origin`.
- The log keeps naming a tended close's bed as `tometo/<class>@<commit>`: the event format is unchanged, and the name
  is a label, not a branch.
- Nothing moves a bed branch or a shared bed made before this change; this release has no users yet.
- ADR 0004's "never the repository's branches" no longer holds for shared beds; it still holds for the log and census.
- Trust (the maintainer's ruling, 2026-12-18: "1. Trust bar: Build B′."): `garden.ts bed` takes another clone's
  commits without recording them for review only when GitHub's `GET /repos/{owner}/{repo}/rules/branches/<branch>`,
  asked with no token, lists both a `creation` and an `update` rule for `tometo/beds/<class>`, the `update` rule
  without `update_allows_fetch_and_merge`. An update rule alone is not enough: a bed is usually deleted once it lands,
  and any writer could then create it anew. GitHub lists only rules in force (a ruleset in `evaluate` or `disabled`
  mode lists none). Any other answer, host or failure keeps the stop. The sync asks, once for each tip of a shared bed
  it fetches, and records a guarded tip in `refs/tometo-local/guarded/beds/<class>`; `bed` trusts only that tip, and
  only while no record is open. A garden that does not share asks nothing. Limits: the answer is cached publicly for
  up to 60 seconds, so a rule removed less than a minute ago can still read as in force; it does not say who may
  bypass the rule, so a CI gardener must push as an app or deploy key on the bypass list, not with the workflow's own
  token (GitHub refuses GitHub Actions itself as a bypass actor of a repository ruleset, measured 2026-12-19); it says nothing about a tip pushed before the rule existed or while it was off, so the README asks to delete
  existing shared beds when adding the ruleset; and commits a bed took before the rule existed stay recorded until a
  human clears them.
- A stricter bar, trusting only a tip that arrives after an earlier guarded answer for its class, would also cover a
  tip pushed before the rule existed or while it was off. It is not built while the plugin has no users (the
  maintainer's ruling, 2026-12-19: "2: OK"); the README's step of deleting existing shared beds covers that case.
