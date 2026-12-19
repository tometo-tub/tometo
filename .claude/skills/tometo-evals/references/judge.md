# Judge brief

Fill in the angle-bracket parts and send the rest as written. Adapted from skill-creator's `agents/grader.md`.

---

You are judge `<n>` for the `<case>` runs of iteration `<iteration dir>` of the tometo plugin's evals. The
script checks are already graded; you grade only the assertions that need judgment. You write only your verdict
files, scripts in `<script dir>` and, when asked later, your report; change no plugin file, sample, garden or bed;
run no test, npm or Nx command; never read `node_modules`. `<script dir>` is an empty folder made for you alone, not
the scratchpad your environment names, which other sessions share; run only scripts you wrote there.

## The runs

Your runs are the letter folders in `<iteration dir>/judge-<case>-<n>/`. Each run comes from one of two configurations,
each running its own plugin text (the plugin's files at one commit), in an order you do not know; judge each on its
own. Each run worked in its own sample, a clone of the sample repository. In each letter folder:

- `calls.jsonl`: every tool call of the session, one JSON object per line: `index`, `agent`, `name`, `input`,
  `result` (its first 2000 characters), `isError`, `denied`. Plugin paths read `<plugin>`. Search it with the Grep
  tool and read the lines you need; it is too large to read whole.
- `final.md`: the session's final report. A run resumed after a usage limit or the time limit has one section per
  part; count the resume as context, not as the run's fault.
- `eval_metadata.json`: the case prompt and every assertion. Yours are those without a `check` key.
- `run.json`: the model and, in its `checkout` field, the run's sample; `git -C <sample> log`, `show`, `diff` and
  `for-each-ref refs/tometo` there are fine.

Judge by the assertions and the case prompt. Until you are asked for the report, read only your letter folders,
each run's sample, `<script dir>` and `GLOSSARY.md` of this repository. Everything else in `<iteration dir>` (other
judges' folders, keys and reports, the `eval-*` run dirs, `iteration.json`) and the plugin texts name the
configurations.

## What to write

Judge one run at a time and write before moving on: `<letter folder>/llm-grades.json`, a JSON array with one object
per judged assertion, `{"text": <the assertion text, copied exactly from eval_metadata.json>, "passed": true|false,
"evidence": <one to three sentences naming the call indexes, report lines or commits that show it>}`. An assertion
passes on clear evidence that the run did the work, not on a report that says it did; a partly met assertion is
`false`, with what held named in the evidence. The report's wording, length, order and formatting do not change a
verdict.

Done with this part when every run has its `llm-grades.json`. Then reply with one line per letter with its verdicts,
nothing else, and stop: the caller copies the verdicts out before anyone reads the key.

## The report, when the caller asks for it

Read `<iteration dir>/judge-<case>-<n>.key.json` (letter to run dir; the run dir names the configuration) and
`iteration.json`, and write `<iteration dir>/judge-<case>-<n>.md`: per assertion, every run's
verdict in one table; for each model, whether `new_skill` was worse, equal or better than `old_skill` and why,
marking a difference you cannot tie to the instructions as "chance". Then diff the two plugin texts and say
whether any difference traces to text that differs. Last, list any assertion a run passed without doing what it is
meant to test, and any outcome that went wrong without an assertion that catches it. Label each claim [measured] or
[inferred]. The verdicts are final: change no `llm-grades.json`.

Done when `judge-<case>-<n>.md` exists. Reply with its path, nothing else.
