---
name: tometo-evals
description: Measure a change to a tometo skill, agent or reference against the text before it on the seed and tend passes, graded by scripts and blind LLM judges. Use before keeping such a change, or to rerun an earlier round.
---

# tometo eval rounds

The method is skill-creator's (iterations, two configurations, assertions graded `{text, passed, evidence}`, a
benchmark and an analyst step), with runs as slim `claude -p` sessions and no human review pages: scripts and LLM
judges decide. Cases and assertions: `.claude/evals/tometo/evals.json`. Everything a round writes goes under
`.claude/evals/tometo-workspace/`, which git ignores.

Three words name one thing each here. A **configuration** (`new_skill` or `old_skill`) runs one **plugin text**, the
plugin's files at one commit. A **sample** is the clone of the sample repository that one run works in. A
**run dir** (`<run dir>`) is the folder under the iteration dir where `eval-run.ts` keeps one run's outputs.

`eval-run.ts` reads its settings from the environment; its header says which subcommand reads which:
`LZ_EVAL_SAMPLES_ROOT` (a folder for the samples, outside this repository), `LZ_EVAL_SAMPLE_ORIGIN` (the bare origin
of the sample repository), `LZ_EVAL_RUN_SLIM` (the path of the slim runner, `run-slim.ts`), and on a shared machine
`LZ_EVAL_HEAVY_LOCK` (the path of `heavy-lock.ts`) with `LZ_EVAL_LOCK_OWNER`.

Each case's `allow` list in `evals.json` stands in for the grant a user gives the plugin's commands; it is not a
boundary. Its patterns also match commands that run anything (`npm --prefix <dir> exec`, `npx --no -c`, a `git -c`
option), and the runs are unsandboxed on this machine, so run only plugin texts and sample origins you trust. The
limits in the judge and analyst briefs are theirs alone too: nothing enforces them, so give the judges and the analyst
only runs of samples you made.

## 1. Set up the iteration

1. Put each plugin text in its own worktree: `git worktree add <dir> <commit>` outside this repository, with folder
   names that do not say which text is which (`wt-a`, `wt-b`), then `npm ci --prefix <dir>/plugins/tometo` in
   that fresh worktree.
2. Write `.claude/evals/tometo-workspace/iteration-<n>/iteration.json`, `new_skill` (the change) first and
   `old_skill` (the text before it) second: the benchmark's delta is the first minus the second, and the judges and
   step 5 use these names. Take three runs per configuration and model; step 5 says when to raise them to ten.

   ```json
   {
     "configs": {
       "new_skill": { "plugin": "<dir>/plugins/tometo", "commit": "<sha>", "text": "<what changed>" },
       "old_skill": { "plugin": "<dir>/plugins/tometo", "commit": "<sha>", "text": "<the text before it>" }
     },
     "models": ["sonnet", "opus"],
     "runs": 3
   }
   ```

3. `node tools/evals/eval-run.ts scaffold <iteration dir>`. It keeps every sample that exists and makes the missing
   ones, so after raising `runs` it scaffolds only the new runs' samples.

Done when every configuration, model and run has a sample whose garden `garden.ts open` started: in the sample's own
refs, or, for a plugin text from before the garden moved into the repository, in a `.garden` clone beside it.

## 2. Run the cases

`node tools/evals/eval-run.ts run <iteration dir> garden-seed`, then, once every seed run exited 0 (itself or through
a resume), the same with `tend`, which runs on the gardens the seed pass filled. Each prints one
`<run dir> exit <status>` line per run and exits 1 when any run failed. `run` starts only the runs that have no result
yet. Each case's `timeoutMinutes` in `evals.json` caps a run; run them in the background. On a shared machine, run
a case in parts: `--limit <n>` with `--concurrency <n>` starts one wave of `n` runs per call, so each call holds the
heavy-run lock for one wave and other sessions get in between. Lars, 2026-11-04: "Ideally, batches shouldn't take
more than 30 minutes rather than 75 minutes." A seed wave of two fits; a tend run does not (23 minutes at the median
in iteration 12, up to 40). On 2026-12-01 Claude asked Lars whether to "allow an exception for one unsplittable eval
run per slot, at most 45 minutes, with tometo saying so in its 'starting' message", and he answered "1: OK". So run
tend with `--concurrency 1 --limit 1`, one run per call in a slot of at most 45 minutes, and say in the lock's
"starting" message that it uses that exception. Never stop `eval-run` while its runs are going: the runs
die with it, and each one then starts over from its seed run (iteration 13, two tend runs).

A run that did not exit 0 has its cause in its newest `outputs/result*.json`: `status`, `stderr` and the last
`result` line of `stdout`. Resume a tend run a usage limit or the time limit stopped with
`node tools/evals/eval-run.ts resume <iteration dir> tend <run dir>...`, which continues its session into
`outputs/result-resume-<n>.json`. A seed run cannot resume: `garden` runs forked, so its work was in a subagent
the session cannot continue, and the resumed session's own Skill call is refused. Start a stopped seed run, or a run
that crashed for another reason, over on its own and keep every other run:
`node tools/evals/eval-run.ts rerun <iteration dir> garden-seed <seed run dir>...` moves the named runs and their
samples' later runs (their tend runs) into the first free `<iteration dir>/set-aside-<n>/`, moves their samples with
`.garden` and `-origin.git` into the first free `<samples root>/set-aside-<n>/` (the two numbers can differ),
scaffolds fresh samples and runs the seed pass. Once every seed rerun exited 0,
`node tools/evals/eval-run.ts rerun <iteration dir> tend <tend run dir>...` runs the tend runs it set aside. A tend run
that crashed starts over the same way, from its seed run, and so do two more: one the time limit killed, whose
`result.json` names no session, and one the usage limit stopped before it read the skill's references, because a
resumed session keeps none of the skill's permissions and its first reference read is refused (iteration 9, two
runs). A killed tend run can leave an Nx daemon running in its bed, and `rerun` then fails to move the sample; stop the
process whose command line names the sample first. Delete the `set-aside-<n>` folders once nothing in them is
wanted.

Done when every run exited 0, itself or through a resume.

## 3. Grade

1. `node tools/evals/eval-grade.ts <run dir>...` for every run: it writes `outputs/calls.jsonl`, `outputs/final.md`,
   `timing.json` and `grading.json`, with the script checks graded and each judged assertion under `needs_review`.
2. First judge, for each case: `node tools/evals/eval-blind.ts blind <iteration dir> <case> 1` copies every run of
   the case to `judge-<case>-1/<letter>/`. Send one judge agent (Opus at medium effort, `opus-medium` where
   defined), briefed from [references/judge.md](references/judge.md) with that folder and, as `<script dir>`, a new
   empty folder outside this repository made for this judge alone, such as
   `<scratchpad>/<iteration>-judge-<case>-<n>-scripts` (two judges that shared a scratch folder each ran another
   session's stale script of the same name, iteration 17). When it replies with its
   verdicts, run `node tools/evals/eval-blind.ts unblind <iteration dir> <case> 1`, and `eval-grade.ts` on every run
   again. `unblind` refuses a verdict file whose texts are not the case's judged assertions; send that judge back to
   fix it. Only after `unblind` copied the verdicts, ask the same judge (SendMessage) for the report part of its brief.
3. Second judge: where the configurations' pass counts on a judged assertion differ for a model, blind every run of
   that model and case for judge 2 (`blind <iteration dir> <case> 2 <run dir>...`), judge, unblind and grade again.
   `eval-grade.ts` takes the judges' majority; a split leaves `judges split: <assertion>` under `needs_review`.
4. Third judge: blind each run with a split for judge 3 the same way, judge, unblind and grade again.

After raising `runs` (step 5), judge only the new runs and keep the verdicts of the runs judged before. First move each
`judge-<case>-<n>/` folder, its `judge-<case>-<n>.key.json` and its `judge-<case>-<n>.md` aside to
`judge-<case>-<n>-runs-1-<old runs>` (keeping each suffix), because `blind` refuses a judge folder that exists; then
name the new run dirs to `blind`, for judge 1 too. For judges 2 and 3, count the pass counts over every run, and
blind only runs that have no `llm-grades-2.json` (judge 2) or `llm-grades-3.json` (judge 3) yet. `blind` takes at most
26 runs at once, and raising `runs` from three to ten gives 28 new runs per case, so blind one model's runs at a time:
blind, judge and unblind one model, move its judge files aside as above (with the model in the name), then the next.

Every blinded batch holds runs of both configurations, as even as the runs allow: a judge reads an unclear assertion
one way within a batch, and a batch of one configuration turns that reading into a gap between the configurations
(iteration 12: judge 1 failed an assertion in every run of a new_skill batch and passed it in every run of an
old_skill batch, while judge 2, with both in one batch, scored them 4 of 7 and 5 of 7). Wait for the runs that are
still going rather than blind one configuration alone.

Done when no `grading.json` holds a `needs_review` entry.

## 4. Benchmark and analyse

1. `node tools/evals/eval-benchmark.ts <iteration dir> tometo` writes `benchmark.json`, `benchmark.md` and
   `summary.md` (Pass@k and Pass^k per case, model and configuration). It refuses an eval folder where judge 2 read
   some runs and not others (a rerun drops the verdicts of its earlier attempt); blind the runs it names for judge 2.
2. One analyst agent (Opus at medium effort), briefed from [references/analyst.md](references/analyst.md), writes
   the analysis to `<iteration dir>/iteration-analysis.md` as it goes (a subagent's own Write of a file named
   `analysis*` is refused); copy it to `analysis.md` when it is done.

Done when `benchmark.md`, `summary.md` and `analysis.md` exist.

## 5. Decide

Read `benchmark.md`, `summary.md`, `analysis.md` and the judges' `judge-<case>-<n>.md` files. Name every assertion
where `new_skill` did worse for a model, and trace each to text that differs or call it chance. Unless the request
names another rule, keep the change only where no judged or script assertion got worse for any model.

When the results are not clear, raise `runs` from three to ten instead of deciding, and keep the runs already done:
Lars's rule (2026-11-23), "When eval results aren't clear, raise n from 3 to 10, keeping existing 3 runs in the 10
group instead of a full re-run when possible." Results are not clear when a worse assertion traces to no text that
differs, or when the gain the change targets rests on one run per model. Set `runs` in `iteration.json` and go back to
step 1.3; steps 2 to 4 then run and judge only the new runs, and the benchmark covers every run. When ten runs would
go past a budget the request set, or a configuration's runs were reused from an earlier iteration and cannot be
extended, record the unclear result with the cost of raising it and ask the requester before raising.

Record each assertion the judges call passed without the work, and each outcome they list as caught by no assertion,
as a proposed change to `evals.json` in `decision.md`.

Record the decision with its evidence in `<iteration dir>/decision.md`, which git ignores, and its outcome in one line
in the plan or log the round belongs to. Then remove each sample, its `.garden` clone if it has one,
and its `-origin.git` (all under `LZ_EVAL_SAMPLES_ROOT`), and `git worktree remove` the worktrees of step 1.

Done when the decision, every worse assertion with its cause and the proposed `evals.json` changes are recorded and
the samples and worktrees are gone.
