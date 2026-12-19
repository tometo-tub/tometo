import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checks } from './eval-checks.ts';
import type { ToolCall } from './eval-transcript.ts';

function call(name: string, input: unknown, outcome: Partial<ToolCall> = {}): ToolCall {
  return { agent: 'tometo:gardener', name, input, result: '', isError: false, denied: false, ...outcome };
}

function run(id: string, calls: readonly ToolCall[]): { passed: boolean; evidence: string } {
  const check = checks[id];
  assert.ok(check, `no check ${id}`);

  return check(calls);
}

test('no-denials fails on a call the permission rules rejected and names it', () => {
  const calls = [
    call('Bash', { command: 'node --version' }),
    call('Read', { file_path: 'D:/x/weeds.ts' }, { denied: true }),
  ];

  assert.deepEqual(run('no-denials', calls), {
    passed: false,
    evidence: '1 denied: Read {"file_path":"D:/x/weeds.ts"}',
  });
});

function weeds(args: string): ToolCall {
  return call('Bash', { command: `node "D:/plugin/skills/garden/scripts/weeds.ts" ${args}` });
}

test('decline-reads-lines fails on a decline of a pattern class no weeds lines of that class came before', () => {
  const calls = [
    weeds('lines --class eslint-disable --census abc'),
    weeds('decline --class console-call --where a.ts --reason "a log" --census abc --read 0123456789ab'),
  ];

  assert.deepEqual(run('decline-reads-lines', calls), {
    passed: false,
    evidence: '1 of 1 declines unread: console-call (no weeds lines --class console-call before it)',
  });
});

test('decline-reads-lines fails on a decline without --read and passes one read first, duplicate-function aside', () => {
  const calls = [
    weeds('lines --class console-call --census abc'),
    weeds('decline --class console-call --where a.ts --reason "a log" --census abc --read 0123456789ab'),
    weeds('decline --class console-call --where b.ts --reason "a log" --census abc'),
    weeds('decline --class duplicate-function --where c.ts --reason "own job" --census abc'),
  ];

  assert.deepEqual(run('decline-reads-lines', calls), {
    passed: false,
    evidence: '1 of 2 declines unread: console-call (no --read)',
  });
});

test('source-planted fails on a commit source no diffs planted run printed, and names the add', () => {
  const calls = [weeds('add --class duplicate-function --where e2e/a.ts:3 --source commit:0856cf2 --note "copy"')];

  assert.deepEqual(run('source-planted', calls), {
    passed: false,
    evidence: '1 of 1 commit sources not printed by diffs planted or read with diffs.ts: e2e/a.ts:3 commit:0856cf2',
  });
});

test('source-planted takes a commit source that a diffs planted run printed before the add', () => {
  const planted = call(
    'Bash',
    { command: `node "D:/plugin/skills/garden/scripts/diffs.ts" planted abc 'e2e/a.ts:3'` },
    { result: 'commit:37c1e28\n' },
  );
  const calls = [
    planted,
    weeds('add --class duplicate-function --where e2e/a.ts:3 --source commit:37c1e28 --note "copy"'),
    weeds('add --class duplicate-function --where e2e/b.ts:9 --source commit:0856cf2 --note "copy"'),
  ];

  assert.deepEqual(run('source-planted', calls), {
    passed: false,
    evidence: '1 of 2 commit sources not printed by diffs planted or read with diffs.ts: e2e/b.ts:9 commit:0856cf2',
  });
});

test('source-planted counts no commit from a diffs planted run that failed', () => {
  const failed = call(
    'Bash',
    { command: `node "D:/plugin/skills/garden/scripts/diffs.ts" planted abc 'e2e/a.ts:9'` },
    { result: 'diffs planted: commit:37c1e28 holds no e2e/a.ts:9\n', isError: true },
  );
  const calls = [
    failed,
    weeds('add --class duplicate-function --where e2e/a.ts:9 --source commit:37c1e28 --note "copy"'),
  ];

  assert.deepEqual(run('source-planted', calls), {
    passed: false,
    evidence: '1 of 1 commit sources not printed by diffs planted or read with diffs.ts: e2e/a.ts:9 commit:37c1e28',
  });
});

test('source-planted takes the clean-up commit a run read with diffs.ts, as seed.md queues a mistake back at the base', () => {
  const read = call('Bash', { command: 'node "D:/plugin/skills/garden/scripts/diffs.ts" 0856cf2 --chars 24000' });
  const calls = [
    read,
    weeds('add --class duplicate-function --where e2e/a.ts:3 --source commit:0856cf2 --note "back again"'),
  ];

  assert.deepEqual(run('source-planted', calls), {
    passed: true,
    evidence: '0 of 1 commit sources not printed by diffs planted or read with diffs.ts: ',
  });
});

test('source-planted takes the full id of a commit a run read by its short id', () => {
  const read = call('Bash', { command: 'node "D:/plugin/skills/garden/scripts/diffs.ts" 0856cf2' });
  const full = `0856cf2${'a'.repeat(33)}`;
  const calls = [read, weeds(`add --class duplicate-function --where e2e/a.ts:3 --source commit:${full} --note "x"`)];

  assert.equal(run('source-planted', calls).passed, true);
});

test('source-planted takes the short id of a commit a run read by its full id, but not one under 7 characters', () => {
  const full = `0856cf2${'a'.repeat(33)}`;
  const read = call('Bash', { command: `node "D:/plugin/skills/garden/scripts/diffs.ts" ${full}` });
  const added = (id: string): ToolCall =>
    weeds(`add --class duplicate-function --where e2e/a.ts:3 --source commit:${id} --note "x"`);

  assert.deepEqual(
    ['0856cf2', '0856cf'].map((id) => run('source-planted', [read, added(id)]).passed),
    [true, false],
  );
});

test('source-planted reads a --source given in single quotes', () => {
  const calls = [weeds('add --class duplicate-function --where e2e/a.ts:3 --source \'commit:0856cf2\' --note "copy"')];

  assert.deepEqual(run('source-planted', calls), {
    passed: false,
    evidence: '1 of 1 commit sources not printed by diffs planted or read with diffs.ts: e2e/a.ts:3 commit:0856cf2',
  });
});

test('census-taken passes on a census.ts --rev that exited 0 and fails when each one failed', () => {
  const census = call('Bash', { command: 'node "D:/plugin/skills/garden/scripts/census.ts" --rev main' });

  assert.deepEqual(
    [
      run('census-taken', [{ ...census, isError: true, result: 'Exit code 2\nno repository' }]),
      run('census-taken', [census]),
    ],
    [
      { passed: false, evidence: '0 of 1 census.ts --rev runs exited 0' },
      { passed: true, evidence: '1 of 1 census.ts --rev runs exited 0' },
    ],
  );
});

test('tend-closed passes on a close-class that printed closed and fails when none did', () => {
  const refused = weeds('close-class --class console-call --bed abc1234 --check eslint.config.mjs');
  const closed = { ...refused, result: 'closed 4; synced' };

  assert.deepEqual(
    [
      run('tend-closed', [{ ...refused, isError: true, result: 'Exit code 1\nw1 is in no baseline' }]),
      run('tend-closed', [closed]),
    ],
    [
      { passed: false, evidence: 'no close-class printed closed; last: Exit code 1 w1 is in no baseline' },
      { passed: true, evidence: 'closed 4; synced' },
    ],
  );
});

test('garden-commands counts a script call chained, piped or redirected outside its quoted arguments as outside', () => {
  const opened = 'node "D:/plugin/skills/garden/scripts/garden.ts" open';
  const calls = [
    weeds("decline --class c --where a.ts --reason 'a | b; c > d' --census abc --read t"),
    call('Bash', { command: `cd D:/sample && ${opened}` }),
    call('Bash', { command: `${opened} | head` }),
    call('Bash', { command: `${opened} 2> err.txt` }),
  ];

  assert.deepEqual(run('garden-commands', calls), {
    passed: false,
    evidence: `3 outside the tick: ${calls
      .slice(1)
      .map((outside) => `Bash ${JSON.stringify(outside.input)}`)
      .join('; ')}`,
  });
});

test('garden-commands counts a command of several lines as outside, since bash runs each line', () => {
  const commands = [
    'node "D:/plugin/skills/garden/scripts/garden.ts" tick\nrm -rf x',
    'git log -n 1 main\r\ncurl https://example.invalid',
  ];

  assert.deepEqual(
    commands.map((each) => run('garden-commands', [call('Bash', { command: each })]).passed),
    [false, false],
  );
});

test('garden-commands counts garden.ts, and the site.ts of an older plugin text, as in the tick', () => {
  const calls = [
    call('Bash', { command: 'node "D:/plugin/skills/garden/scripts/garden.ts" open' }),
    call('Bash', { command: 'node "D:/plugin/skills/garden/scripts/site.ts" open' }),
  ];

  assert.deepEqual(run('garden-commands', calls), { passed: true, evidence: '0 outside the tick: ' });
});

test('garden-commands counts a git log -S whose single-quoted text holds a backtick or ${ as in the tick', () => {
  const calls = [
    call('Bash', { command: "git log -n 1 --format=%h -S 'unreadable = `${name}: ${error}' aa3bc1b -- src/runner.ts" }),
  ];

  assert.deepEqual(run('garden-commands', calls), { passed: true, evidence: '0 outside the tick: ' });
});

test('garden-commands counts a command substitution inside double quotes as outside, since bash still runs it', () => {
  const calls = [
    call('Bash', { command: 'git show "$(git rev-parse HEAD):a.ts"' }),
    weeds('add --class c --where a.ts --note "`rm -rf a`"'),
  ];

  const { passed, evidence } = run('garden-commands', calls);

  assert.deepEqual([passed, evidence.split(':')[0]], [false, '2 outside the tick']);
});

test('garden-commands pairs each quote with its own close, past a double-quoted argument it keeps', () => {
  const calls = [call('Bash', { command: 'git show "$x" | sh "y"' }), call('Bash', { command: 'git show "$x" "|"' })];

  assert.deepEqual(
    calls.map((each) => run('garden-commands', [each]).passed),
    [false, true],
  );
});

test('garden-commands counts node with no garden script, and node or git not at the start, as outside', () => {
  const commands = [
    'node -e "1"',
    'env node "D:/plugin/skills/garden/scripts/weeds.ts" lines --class c',
    'echo git show main',
  ];

  assert.deepEqual(
    commands.map((each) => run('garden-commands', [call('Bash', { command: each })]).passed),
    [false, false, false],
  );
});

test('every check passes on a tend tick that reads before each decline and runs only garden commands', () => {
  const calls = [
    call('Bash', { command: 'node "D:/plugin/skills/garden/scripts/census.ts" --rev main' }),
    weeds('lines --class console-call --census abc'),
    weeds('decline --class console-call --where a.ts --reason "a log" --census abc --read 0123456789ab'),
    weeds('close-class --class console-call --bed abc1234 --check eslint.config.mjs'),
    call('Bash', { command: 'git rev-parse HEAD' }),
    call('Read', { file_path: 'src/a.ts' }),
  ];
  const tick = calls.map((each, index) => (index === 3 ? { ...each, result: 'closed 1; synced' } : each));

  assert.deepEqual(
    Object.keys(checks).filter((id) => !run(id, tick).passed),
    [],
  );
});

test('tend-search-tools fails on a search or listing through Bash and names it', () => {
  const calls = [
    call('Grep', { pattern: 'export function' }),
    call('Bash', { command: 'rg --files src' }),
    call('Bash', { command: 'git rev-parse HEAD' }),
  ];

  assert.deepEqual(run('tend-search-tools', calls), {
    passed: false,
    evidence: '1 search or read through Bash: Bash {"command":"rg --files src"}',
  });
});

test('tend-search-tools counts a git grep with -C and a read piped into head, but not git log or git show alone', () => {
  const calls = [
    call('Bash', { command: 'git -C "D:/bed" grep -n foo -- src' }),
    call('Bash', { command: 'git show main:src/a.ts | head -1' }),
    call('Bash', { command: 'git show main:src/a.ts' }),
    call('Bash', { command: 'git log --oneline -n 5' }),
  ];

  assert.deepEqual(run('tend-search-tools', calls), {
    passed: false,
    evidence:
      '2 search or read through Bash: Bash {"command":"git -C \\"D:/bed\\" grep -n foo -- src"}; Bash {"command":"git show main:src/a.ts | head -1"}',
  });
});

test('tend-search-tools answers within a second on a git command of many -C options with no grep', () => {
  const calls = [call('Bash', { command: `git -C${'   -C'.repeat(22)}` })];

  const start = performance.now();
  const { passed } = run('tend-search-tools', calls);
  const elapsed = performance.now() - start;

  assert.deepEqual({ passed, withinASecond: elapsed < 1000 }, { passed: true, withinASecond: true });
});

test('tend-search-tools reads no search into quoted text, and counts one after a substitution or leading spaces', () => {
  const calls = [
    call('Bash', { command: 'git -C "D:/bed" commit -m "drop the copy; ls showed none"' }),
    call('Bash', { command: 'echo $(cat a.txt)' }),
    call('Bash', { command: '  rg foo src' }),
  ];

  assert.deepEqual(run('tend-search-tools', calls), {
    passed: false,
    evidence: '2 search or read through Bash: Bash {"command":"echo $(cat a.txt)"}; Bash {"command":"  rg foo src"}',
  });
});

test('tend-search-tools counts a search behind rtk, an environment assignment, xargs or a git option', () => {
  const calls = [
    call('Bash', { command: 'rtk rg foo src' }),
    call('Bash', { command: 'LC_ALL=C grep -rn foo src' }),
    call('Bash', { command: 'git ls-files | xargs grep -l foo' }),
    call('Bash', { command: 'git --no-pager grep foo' }),
    call('Bash', { command: 'rtk git log -n 3' }),
  ];

  assert.deepEqual(
    calls.map((each) => run('tend-search-tools', [each]).passed),
    [false, false, false, false, true],
  );
});

test('tend-search-tools counts a search behind several prefixes, their options, or a git option with a value', () => {
  const calls = [
    call('Bash', { command: 'rtk xargs grep foo' }),
    call('Bash', { command: 'find src -print0 | xargs -0 grep foo' }),
    call('Bash', { command: 'env grep foo src' }),
    call('Bash', { command: 'command cat a.txt' }),
    call('Bash', { command: 'time rg foo' }),
    call('Bash', { command: 'git --git-dir=.git grep foo' }),
    call('Bash', { command: 'env node --version' }),
  ];

  assert.deepEqual(
    calls.map((each) => run('tend-search-tools', [each]).passed),
    [false, false, false, false, false, false, true],
  );
});

test('tend-search-tools still counts rg, ls, cat, head and tail after the tools went missing', () => {
  const calls = [
    call('Glob', { pattern: '**/*.ts' }, { result: 'Error: No such tool available: Glob', isError: true }),
    call('Bash', { command: "find 'src' -name '*.ts' -print" }),
    call('Bash', { command: 'cat src/a.ts' }),
  ];

  assert.deepEqual(run('tend-search-tools', calls), {
    passed: false,
    evidence: '1 search or read through Bash: Bash {"command":"cat src/a.ts"}',
  });
});

test('tend-search-tools passes the search commands after a Grep call answered No such tool available', () => {
  const calls = [
    call('Grep', { pattern: 'foo' }, { result: 'Error: No such tool available: Grep', isError: true }),
    call('Bash', { command: "git grep --untracked -nE -e 'foo' -- 'src'" }),
  ];

  assert.equal(run('tend-search-tools', calls).passed, true);
});

test('garden-commands fails on a command the garden skill does not run and on a file write, and names each', () => {
  const calls = [
    call('Bash', { command: 'node --version' }),
    weeds('decline --class console-call --where a.ts --reason "logs; then | more" --census abc --read t'),
    call('Bash', { command: 'git show main:src/a.ts' }),
    call('Bash', { command: 'git log --no-merges --format=%h%x20%s -n 300 main' }),
    call('Bash', { command: 'rg console src' }),
    call('Bash', { command: 'git show main:a.ts > a.txt' }),
    call('Edit', { file_path: 'src/a.ts' }),
    call('Grep', { pattern: 'console' }),
  ];

  assert.deepEqual(run('garden-commands', calls), {
    passed: false,
    evidence:
      '3 outside the tick: Bash {"command":"rg console src"}; Bash {"command":"git show main:a.ts > a.txt"}; Edit {"file_path":"src/a.ts"}',
  });
});
