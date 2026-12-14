// Run: node --test weeds.test.ts
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse, sep } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { maxClockOf, planAdd, replay, stamp, weedId } from './log.ts';
import type { AddEvent, AddInput, AddOutcome, EventDraft, GardenEvent } from './log.ts';
import { commit, now, repo } from './test-repo.ts';
import { censusText, planted, writeCensusText } from './test-garden.ts';
import { logFiles, writeToLogByHand } from './test-log.ts';
import { cli, homeAt, script, seedListed, tendedBy } from './test-weeds.ts';
import { addStatus, parseCloseFlags, validateAdd } from './weeds.ts';
import type { BaseLabel } from './weeds-landed.ts';

function input(overrides: Partial<AddInput> = {}): AddInput {
  return {
    class: 'hollow-assertion',
    where: 'src/a.spec.ts:3',
    source: 'census:hollow-assertion',
    note: 'assert.ok(true)',
    layer: 2,
    ...overrides,
  };
}

function grow(events: readonly GardenEvent[], ...drafts: EventDraft[]): GardenEvent[] {
  return [...events, ...stamp(drafts, maxClockOf(events), now)];
}

function draftOf(outcome: AddOutcome): EventDraft<AddEvent> {
  if (outcome.said === 'added' || outcome.said === 'regrown') {
    return outcome.drafts[0];
  }

  throw new Error(`${outcome.said} plans no add`);
}

const notOffBase = (): BaseLabel => 'no label';

function closing(id: string, kind: 'one-off' | 'kept', by: string, weedClass = 'hollow-assertion'): EventDraft {
  return { op: 'close', ids: [id], class: weedClass, kind, by, check: null };
}

function tending(id: string, by: string, check: string, weedClass = 'any-type'): EventDraft {
  return { op: 'close', ids: [id], class: weedClass, kind: 'tended', by, check };
}

function idOf(status: string): string {
  return status.trim().split(' ')[1] ?? '';
}

function checkout(t: TestContext): string {
  return planted(t);
}

test('add prints added for a new weed and seen for the same class, place and source', () => {
  const first = planAdd([], input(), now);
  const again = planAdd(grow([], draftOf(first)), input(), now);

  assert.deepEqual(
    [addStatus(first, notOffBase), addStatus(again, notOffBase)],
    [`added ${first.id}`, `seen ${first.id}`],
  );
});

test('add prints a regrown weed with the bed and check of the tend pass it came back after', () => {
  const first = draftOf(planAdd([], input({ where: 'src/a.spec.ts:3', source: 'commit:aaa1111' }), now));
  const tended = tending(first.id, 'tometo/hollow-assertion@bbb2222', 'eslint.config.mjs', 'hollow-assertion');

  const back = planAdd(grow([], first, tended), input({ where: 'src/b.spec.ts:8', source: 'commit:ccc3333' }), now);

  assert.equal(
    addStatus(back, notOffBase),
    `regrown ${back.id} after tometo/hollow-assertion@bbb2222 (check: eslint.config.mjs)`,
  );
});

test('add prints kept for a weed closed with keep, which stays out of the queue', () => {
  const first = draftOf(planAdd([], input(), now));
  const events = grow([], first, closing(first.id, 'kept', 'intentional: generated code'));

  const back = planAdd(events, input(), now);

  assert.equal(addStatus(back, notOffBase), `kept ${back.id}`);
  assert.deepEqual(replay(events, now).open, []);
});

test('validation refuses a bad class, an empty place, a source without a kind, and a layer out of range', () => {
  assert.equal(validateAdd(input()), null);
  assert.match(validateAdd(input({ class: 'Bad Class' })) ?? '', /kebab/);
  assert.match(validateAdd(input({ where: ' ' })) ?? '', /where/);
  assert.match(validateAdd(input({ source: 'abc1234' })) ?? '', /kind/);
  assert.match(validateAdd(input({ layer: 7 })) ?? '', /layer/);
});

test('validation refuses a repeated-lesson whose source is not a record, naming the class to queue under', () => {
  assert.equal(
    validateAdd(input({ class: 'repeated-lesson', source: 'commit:a366e49b' })),
    "--class repeated-lesson takes --source lesson:<path>:<line>, a record that holds the lesson; queue a clean-up that did not hold under the mistake's own class",
  );
});

test('validation takes a repeated-lesson whose source is a lesson record', () => {
  assert.equal(validateAdd(input({ class: 'repeated-lesson', source: 'lesson:docs/lessons.md:12' })), null);
});

test('validation refuses a place, source or note holding a control character, which list would print raw', () => {
  assert.deepEqual(
    [
      validateAdd(input({ where: 'src/a.ts:1\nadded deadbeef00' })),
      validateAdd(input({ source: 'commit:abc1234\r' })),
      validateAdd(input({ note: 'cast\tto any' })),
    ],
    [
      '--where must be one line of text without control characters',
      '--source must be one line of text without control characters',
      '--note must be one line of text without control characters',
    ],
  );
});

test('validation refuses a note past 600 characters, which the shared queue would publish, and takes one of 600', () => {
  assert.deepEqual(
    [validateAdd(input({ note: 'a'.repeat(601) })), validateAdd(input({ note: 'a'.repeat(600) }))],
    ['--note must be one sentence of at most 600 characters: the queue is shared with the repository', null],
  );
});

test('validation refuses a note holding a key or token of a known shape, and takes one that names a commit id', () => {
  const refusal =
    '--note holds what looks like a key or token; the queue is shared with the repository, so name it in words';
  // Built from parts, so no secret scanner reads this file as holding a key.
  const shapes = [
    ['gh', 'p_', 'A1b2'.repeat(9)],
    ['github', '_pat_', 'A1b2'.repeat(6)],
    ['AK', 'IA', 'ABCD2345'.repeat(2)],
    ['sk', '-', 'a1B2'.repeat(6)],
    ['xo', 'xb', '-123-456-abc'],
    ['ey', 'JhbGciOiJIUzI1NiJ9.ey', 'JzdWIiOiIxIn0.abc'],
    ['-----BEGIN ', 'OPENSSH', ' PRIVATE KEY-----'],
  ].map((parts) => parts.join(''));

  assert.deepEqual(
    [
      ...shapes.map((shape) => validateAdd(input({ note: `the config holds ${shape} in clear` }))),
      validateAdd(input({ note: `copied in commit ${'a'.repeat(40)} from the old retry wrapper` })),
    ],
    [...shapes.map(() => refusal), null],
  );
});

test('validation also refuses line and paragraph separators and bidirectional controls', () => {
  assert.deepEqual(
    [0x2028, 0x2029, 0x202e].map((codePoint) =>
      validateAdd(input({ note: `cast${String.fromCodePoint(codePoint)}to any` })),
    ),
    Array.from({ length: 3 }, () => '--note must be one line of text without control characters'),
  );
});

test('validation refuses an absolute --where, so no machine path reaches the shared queue', () => {
  assert.deepEqual(
    [
      '/home/ada/repo/src/a.ts:1',
      'C:\\Users\\ada\\repo\\src\\a.ts:1',
      'd:/repo/src/a.ts',
      '\\\\server\\share\\a.ts',
    ].map((where) => validateAdd(input({ where }))),
    Array.from({ length: 4 }, () => '--where must be a repository-relative path'),
  );
});

test('validation takes a one-letter root file with a line, which no drive path looks like', () => {
  assert.deepEqual(
    ['a:1', 'b:12', 'C:foo', 'c:1x'].map((where) => validateAdd(input({ where }))),
    [null, null, '--where must be a repository-relative path', '--where must be a repository-relative path'],
  );
});

test('add refuses a layer written other than as plain digits, as hex or with spaces', () => {
  const results = ['0x3', ' 2 '].map((layer) =>
    cli(tmpdir(), ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x', '--layer', layer]),
  );

  assert.deepEqual(
    results.map((result) => [result.status, result.stderr]),
    Array.from({ length: 2 }, () => [2, 'weeds add: --layer must be an integer from 1 to 6\n']),
  );
});

test('groups refuses a --min written other than as plain digits, as an exponent', () => {
  const result = cli(tmpdir(), ['groups', '--min', '1e0']);

  assert.deepEqual(
    [result.status, result.stderr],
    [2, 'weeds groups: --min must be a whole number of at least 1, got 1e0\n'],
  );
});

test('validation refuses a --where in a home folder or above the repository, and takes dots inside a name', () => {
  assert.deepEqual(
    [
      '~/repo/src/a.ts:1',
      '~ada/a.ts',
      '../other/a.ts:1',
      'src/../../a.ts',
      'src\\..\\..\\a.ts',
      'src/a..b.ts:1',
      '.github/x.yml',
    ].map((where) => validateAdd(input({ where }))),
    [...Array.from({ length: 5 }, () => '--where must be a repository-relative path'), null, null],
  );
});

test('validation refuses a --where that ends at a parent folder, with nothing after the two dots', () => {
  assert.deepEqual(
    ['..', 'src/..', 'src\\..'].map((where) => validateAdd(input({ where }))),
    Array.from({ length: 3 }, () => '--where must be a repository-relative path'),
  );
});

test('validation refuses a lesson source whose path is not repository-relative, and leaves other kinds alone', () => {
  assert.deepEqual(
    ['lesson:/home/ada/notes.md', 'lesson:../notes.md', 'lesson:docs/notes.md', 'commit:/abc'].map((source) =>
      validateAdd(input({ source })),
    ),
    [
      '--source lesson:<path> must be a repository-relative path',
      '--source lesson:<path> must be a repository-relative path',
      null,
      null,
    ],
  );
});

test('validation takes the joiners that words and emoji need in paths and notes', () => {
  const nonJoiner = String.fromCodePoint(0x200c);
  const joiner = String.fromCodePoint(0x200d);

  assert.deepEqual(
    [
      validateAdd(input({ where: `src/mi${nonJoiner}khaham.ts:1` })),
      validateAdd(input({ note: `copied from the ${joiner} sequence` })),
    ],
    [null, null],
  );
});

// close-class acts only under the repository's own claim of the class.
function closeUnderClaim(dir: string, args: readonly string[]): ReturnType<typeof cli> {
  const claimed = cli(dir, ['claim', '--class', args[args.indexOf('--class') + 1] ?? '']);
  assert.equal(claimed.status, 0, claimed.stdout);

  return cli(dir, args);
}

test('through the CLI a weed is added, seen, regrown after a close, and kept out after a keep', (t) => {
  const dir = checkout(t);
  const add = ['add', '--class', 'hollow-assertion', '--where', 'src/a.spec.ts:3', '--source', 'census:x'];

  const statuses = [
    cli(dir, add).stdout,
    cli(dir, add).stdout,
    closeUnderClaim(dir, [
      'close-class',
      '--class',
      'hollow-assertion',
      '--tended',
      tendedBy(dir, 'hollow-assertion', { 'scripts/hollow-assertion.test.mjs': 'export {};\n' }),
      '--check',
      'scripts/hollow-assertion.test.mjs',
    ]).stdout,
    cli(dir, add).stdout,
    closeUnderClaim(dir, ['close-class', '--class', 'hollow-assertion', '--keep', 'on purpose']).stdout,
    cli(dir, add).stdout,
  ];

  assert.deepEqual(
    statuses.map((status) => status.split(' ')[0]),
    ['added', 'seen', 'closed', 'regrown', 'kept', 'kept'],
  );
});

test('add takes --where more than once and adds one weed per path, a line each, in one append', (t) => {
  const dir = planted(t);
  writeCensusText(dir, censusText('a'.repeat(40), { duplicates: { foo: ['src/x.ts', 'src/y.ts'] } }));

  const added = cli(dir, [
    'add',
    '--class',
    'duplicate-function',
    '--where',
    'src/x.ts',
    '--where',
    'src/y.ts',
    '--source',
    'census:seed',
    '--note',
    'keep the src/x.ts foo',
  ]);

  assert.deepEqual(
    [added.status, added.stdout, logFiles(dir).size],
    [
      0,
      `added ${weedId('duplicate-function', 'src/x.ts', 'census:seed')}\n` +
        `added ${weedId('duplicate-function', 'src/y.ts', 'census:seed')}\n`,
      2,
    ],
  );
});

test('add takes a --where spelled two ways as the one weed, in its plain form, on the seed list', (t) => {
  const dir = planted(t);
  writeCensusText(dir, censusText('a'.repeat(40), { hits: { 'any-type': ['src/a.ts:1: const a: any = 1;'] } }));

  const added = cli(dir, [
    'add',
    '--class',
    'any-type',
    '--where',
    './src/a.ts:1',
    '--where',
    'src//a.ts:1',
    '--source',
    'census:seed',
  ]);

  assert.deepEqual(
    [added.status, added.stdout, logFiles(dir).size],
    [0, `added ${weedId('any-type', 'src/a.ts:1', 'census:seed')}\n`, 1],
  );
});

test('add takes a --where written with backslashes as the same place written with slashes', (t) => {
  const dir = planted(t);
  writeCensusText(dir, censusText('a'.repeat(40), { hits: { 'any-type': ['src/a.ts:1: const a: any = 1;'] } }));

  const added = cli(dir, ['add', '--class', 'any-type', '--where', 'src\\a.ts:1', '--source', 'census:seed']);

  assert.deepEqual(
    [added.status, added.stdout, logFiles(dir).size],
    [0, `added ${weedId('any-type', 'src/a.ts:1', 'census:seed')}\n`, 1],
  );
});

test('add refuses a --where through a parent folder as given, though its plain form would stay inside', (t) => {
  const dir = planted(t);
  writeCensusText(dir, censusText('a'.repeat(40), { hits: { 'any-type': ['src/a.ts:1: const a: any = 1;'] } }));

  const added = cli(dir, ['add', '--class', 'any-type', '--where', 'src/x/../a.ts:1', '--source', 'census:seed']);

  assert.deepEqual(
    [added.status, added.stderr, logFiles(dir).size],
    [2, 'weeds add: --where must be a repository-relative path\n', 0],
  );
});

test('add refuses a --where whose plain form is a drive or home path, though ./ or .\\ hid it as given', (t) => {
  const dir = planted(t);
  const wheres = [
    './c:/Users/ada/a.ts:1',
    './~/a.ts:1',
    String.raw`./d:\work\a.ts:1`,
    String.raw`.\d:\work\a.ts:1`,
    String.raw`.\~\a.ts:1`,
  ];

  const results = wheres.map((where) =>
    cli(dir, ['add', '--class', 'any-type', '--where', where, '--source', 'commit:abc1234']),
  );

  assert.deepEqual(
    [results.map(({ status, stderr }) => [status, stderr]), logFiles(dir).size],
    [wheres.map(() => [2, 'weeds add: --where must be a repository-relative path\n']), 0],
  );
});

test('add with several --where refuses them all when a later one is off the seed list, and queues none', (t) => {
  const dir = planted(t);
  writeCensusText(dir, censusText('a'.repeat(40), { duplicates: { foo: ['src/x.ts', 'src/y.ts'] } }));

  const added = cli(dir, [
    'add',
    '--class',
    'duplicate-function',
    '--where',
    'src/x.ts',
    '--where',
    'src/z.ts',
    '--source',
    'census:seed',
  ]);

  assert.deepEqual(
    [added.status, added.stderr, logFiles(dir).size],
    [
      2,
      'weeds add: no line of the seed list is duplicate-function in src/z.ts; census:seed is for those lines alone\n',
      0,
    ],
  );
});

test('add refuses a single-value flag given twice rather than keep the last, and records nothing', (t) => {
  const dir = planted(t);

  const added = cli(dir, [
    'add',
    '--class',
    'any-type',
    '--class',
    'ts-ignore',
    '--where',
    'src/a.ts:1',
    '--source',
    'commit:aaa1111',
  ]);

  assert.deepEqual([added.status, added.stderr, logFiles(dir).size], [2, 'weeds add: --class goes once with add\n', 0]);
});

test('close takes --check at most once, as it never closes a class as tended', (t) => {
  const dir = repo(t);

  const closed = cli(dir, ['close', '--id', 'abc', '--one-off', 'r', '--check', 'a.mjs', '--check', 'b.mjs']);

  assert.deepEqual([closed.status, closed.stderr], [2, 'weeds close: --check goes once with close\n']);
});

test('add takes census:seed only for a line of the seed list, and records nothing for another weed', (t) => {
  const dir = seedListed(t);

  const results = [
    ['any-type', 'src/b.ts:1'],
    ['copied-workaround', 'src/a.ts:1'],
  ].map(([weedClass = '', where = '']) =>
    cli(dir, ['add', '--class', weedClass, '--where', where, '--source', 'census:seed']),
  );

  assert.deepEqual(
    [results.map(({ status, stderr }) => [status, stderr]), cli(dir, ['list']).stdout],
    [
      [
        [2, 'weeds add: no line of the seed list is any-type in src/b.ts; census:seed is for those lines alone\n'],
        [
          2,
          'weeds add: no line of the seed list is copied-workaround in src/a.ts; census:seed is for those lines alone\n',
        ],
      ],
      '',
    ],
  );
});

test('through the CLI a tend close records its bed and check, and a weed of the class elsewhere names both', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'commit:aaa1111']);
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': 'export default [];\n' });

  const closed = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
  ]);
  const back = cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:4', '--source', 'commit:ccc3333']);

  const close = [...logFiles(dir).values()].find((event) => event['op'] === 'close');

  assert.equal(closed.stdout, 'closed 1; local\n');
  assert.match(
    back.stdout,
    new RegExp(`^regrown [0-9a-f]{10} after ${by} \\(check: eslint\\.config\\.mjs, base unknown\\)\\n$`),
  );
  assert.deepEqual(
    ['ids', 'class', 'by', 'kind', 'check'].map((field) => close?.[field]),
    [[weedId('any-type', 'src/a.ts:1', 'commit:aaa1111')], 'any-type', by, 'tended', 'eslint.config.mjs'],
  );
});

test('through the CLI a one-off close and a keep each record their reason and kind', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'commit:aaa1111']);
  const oneOff = closeUnderClaim(dir, ['close-class', '--class', 'any-type', '--one-off', 'generated code']);
  cli(dir, ['add', '--class', 'todo-marker', '--where', 'src/b.ts:2', '--source', 'commit:aaa1111']);
  const kept = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'todo-marker',
    '--keep',
    'tracked in the issue tracker',
  ]);

  assert.deepEqual([oneOff.stdout, kept.stdout], ['closed 1; local\n', 'kept 1; local\n']);
  assert.deepEqual(
    [...logFiles(dir).values()]
      .filter((event) => event['op'] === 'close')
      .toSorted((a, b) => Number(a['clock']) - Number(b['clock']))
      .map((event) => [event['by'], event['kind'], event['check']]),
    [
      ['generated code', 'one-off', null],
      ['tracked in the issue tracker', 'kept', null],
    ],
  );
});

test('list shows a regrown weed with the bed and check it came back after', (t) => {
  const dir = checkout(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'commit:aaa1111']);
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': 'export default [];\n' });
  closeUnderClaim(dir, ['close-class', '--class', 'any-type', '--tended', by, '--check', 'eslint.config.mjs']);
  const id = idOf(
    cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:4', '--source', 'commit:ccc3333', '--note', 'cast'])
      .stdout,
  );

  assert.equal(
    cli(dir, ['list', '--class', 'any-type']).stdout,
    `${id} any-type src/b.ts:4 [commit:ccc3333] [regrown after ${by} (check: eslint.config.mjs, base unknown)] cast\n`,
  );
});

test('a mistyped flag is a usage error, not ignored', (t) => {
  const dir = checkout(t);

  const result = cli(dir, ['list', '--clas', 'hollow-assertion']);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /--clas/);
});

test("another command's flag is a usage error, not ignored", (t) => {
  const dir = checkout(t);

  const results = [cli(dir, ['list', '--ready']), cli(dir, ['list', '--min', '3']), cli(dir, ['claim', '--id', 'x'])];

  assert.deepEqual(
    results.map(({ status, stdout, stderr }) => [status, stdout, stderr]),
    [
      [2, '', 'weeds list: --ready is not an option of list\n'],
      [2, '', 'weeds list: --min is not an option of list\n'],
      [2, '', 'weeds claim: --id is not an option of claim\n'],
    ],
  );
});

test('groups refuses a --min that is not a positive whole number, rather than hiding every class', (t) => {
  const dir = checkout(t);

  for (const min of ['two', '0']) {
    const result = cli(dir, ['groups', '--min', min]);

    assert.equal(result.status, 2);
    assert.match(result.stderr, /--min/);
  }
});

test('groups refuses --ready with --min, as the usage gives one or the other', (t) => {
  const dir = checkout(t);

  const result = cli(dir, ['groups', '--ready', '--min', '3']);

  assert.deepEqual(
    [result.status, result.stdout, result.stderr],
    [2, '', 'weeds groups: --ready and --min go apart; give one or the other\n'],
  );
});

test('validation takes layers 1 and 6, refuses 0 and 1.5, and matches the whole class and source', () => {
  assert.equal(validateAdd(input({ layer: 1 })), null);
  assert.equal(validateAdd(input({ layer: 6 })), null);
  assert.match(validateAdd(input({ layer: 0 })) ?? '', /layer/);
  assert.match(validateAdd(input({ layer: 1.5 })) ?? '', /layer/);
  assert.match(validateAdd(input({ class: 'any-type!' })) ?? '', /kebab/);
  assert.match(validateAdd(input({ source: 'see commit:abc' })) ?? '', /kind/);
});

test('the CLI takes no --file, so it writes nowhere but the repository', (t) => {
  const dir = checkout(t);
  const target = join(dir, 'profile');

  const result = cli(dir, [
    'add',
    '--class',
    'any-type',
    '--where',
    'src/a.ts:1',
    '--source',
    'census:any-type',
    '--file',
    target,
  ]);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /--file/);
  assert.equal(existsSync(target), false);
});

test('groups prints a header, then a row per class with its layer or a dash and the date first seen', (t) => {
  const dir = checkout(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type', '--layer', '3']);
  cli(dir, ['add', '--class', 'todo-marker', '--where', 'src/b.ts:1', '--source', 'census:todo-marker']);

  const result = cli(dir, ['groups']);
  const lines = result.stdout.trimEnd().split('\n');

  assert.equal(result.status, 0);
  assert.equal(lines[0], `${'class'.padEnd(36)} open places regrown layer first-seen tending`);
  assert.match(
    lines[1] ?? '',
    new RegExp(`^${'any-type'.padEnd(36)}    1      1       0     3 \\d{4}-\\d{2}-\\d{2} -$`),
  );
  assert.match(
    lines[2] ?? '',
    new RegExp(`^${'todo-marker'.padEnd(36)}    1      1       0     - \\d{4}-\\d{2}-\\d{2} -$`),
  );
});

test('groups --min leaves out classes with fewer open weeds', (t) => {
  const dir = checkout(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'todo-marker', '--where', 'src/c.ts:1', '--source', 'census:todo-marker']);

  const rows = cli(dir, ['groups', '--min', '2']).stdout.trimEnd().split('\n').slice(1);

  assert.deepEqual(
    rows.map((row) => row.split(' ')[0]),
    ['any-type'],
  );
});

test('groups takes a --min of more than one digit, and leaves out a class in fewer places', (t) => {
  const dir = checkout(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);

  const result = cli(dir, ['groups', '--min', '10']);

  assert.deepEqual(
    [result.status, result.stdout, result.stderr],
    [0, `${'class'.padEnd(36)} open places regrown layer first-seen tending\n`, ''],
  );
});

test('groups --min counts places: a class whose open weeds all sit in one file is left out', (t) => {
  const dir = checkout(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  ['412', '476', '499'].forEach((line) => {
    cli(dir, ['add', '--class', 'double-cast', '--where', `src/panel.spec.ts:${line}`, '--source', 'commit:7c4bca3']);
  });

  const rows = cli(dir, ['groups', '--min', '2']).stdout.trimEnd().split('\n').slice(1);

  assert.deepEqual(
    rows.map((row) => row.split(' ')[0]),
    ['any-type'],
  );
});

test('close takes one weed by id and leaves the rest of its class open', (t) => {
  const dir = checkout(t);
  const target = idOf(
    cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']).stdout,
  );
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);

  const result = cli(dir, ['close', '--id', target, '--one-off', 'generated code']);

  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'closed 1; local\n');
  assert.deepEqual(
    cli(dir, ['list'])
      .stdout.trimEnd()
      .split('\n')
      .map((line) => line.split(' ')[2]),
    ['src/b.ts:1'],
  );
});

test('a close needs its target and exactly one non-blank kind of close, and writes nothing without them', (t) => {
  const dir = planted(t);
  const target = idOf(
    cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']).stdout,
  );

  const results = [
    cli(dir, ['close', '--one-off', 'generated code']),
    cli(dir, ['close-class', '--keep', 'on purpose']),
    cli(dir, ['close', '--id', target]),
    cli(dir, ['close', '--id', target, '--one-off', ' ']),
    cli(dir, ['close-class', '--class', 'any-type', '--one-off', 'generated code', '--keep', 'on purpose']),
  ];

  assert.deepEqual(
    results.map((result) => [result.status, result.stderr]),
    [
      [2, 'weeds close: needs --id and exactly one of --tended, --one-off or --keep\n'],
      [2, 'weeds close-class: needs --class and exactly one of --tended, --one-off or --keep\n'],
      [2, 'weeds close: needs --id and exactly one of --tended, --one-off or --keep\n'],
      [2, 'weeds close: needs --id and exactly one of --tended, --one-off or --keep\n'],
      [2, 'weeds close-class: needs --class and exactly one of --tended, --one-off or --keep\n'],
    ],
  );
  assert.equal(logFiles(dir).size, 1);
});

test('a tend close needs a bed of the class it closes and a check, and a check goes with a tend close only', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  const closeClass = ['close-class', '--class', 'any-type'];

  const results = [
    cli(dir, [...closeClass, '--tended', 'tometo/any-type@1a2b3c4']),
    cli(dir, [...closeClass, '--one-off', 'generated code', '--check', 'eslint.config.mjs']),
    cli(dir, [...closeClass, '--tended', 'tometo/todo-marker@1a2b3c4', '--check', 'eslint.config.mjs']),
    cli(dir, [...closeClass, '--tended', 'any-type@1a2b3c4', '--check', 'eslint.config.mjs']),
  ];

  assert.deepEqual(
    results.map((result) => [result.status, result.stderr]),
    [
      [2, 'weeds close-class: --tended needs --check <where the check lives>\n'],
      [2, 'weeds close-class: --check goes with --tended only\n'],
      [2, 'weeds close-class: --tended must be tometo/any-type@<commit>, got tometo/todo-marker@1a2b3c4\n'],
      [2, 'weeds close-class: --tended must be tometo/any-type@<commit>, got any-type@1a2b3c4\n'],
    ],
  );
  assert.equal(logFiles(dir).size, 1);
});

test('a tend close refuses a bed with anything in front of tometo/<class>@<commit>', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);

  const result = cli(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    'xtometo/any-type@1a2b3c4',
    '--check',
    'eslint.config.mjs',
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [2, 'weeds close-class: --tended must be tometo/any-type@<commit>, got xtometo/any-type@1a2b3c4\n'],
  );
  assert.equal(logFiles(dir).size, 1);
});

test('a tend close refuses a bed with anything after tometo/<class>@<commit>', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);

  const result = cli(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    'tometo/any-type@1a2b3c4-extra',
    '--check',
    'eslint.config.mjs',
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [2, 'weeds close-class: --tended must be tometo/any-type@<commit>, got tometo/any-type@1a2b3c4-extra\n'],
  );
  assert.equal(logFiles(dir).size, 1);
});

test('a tend close refuses a check of only spaces, which names no place', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);

  const result = cli(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    'tometo/any-type@1a2b3c4',
    '--check',
    '   ',
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [2, 'weeds close-class: --tended needs --check <where the check lives>\n'],
  );
  assert.equal(logFiles(dir).size, 1);
});

test('a tend close refuses a check that is not repository-relative and writes nothing', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  const tended = ['close-class', '--class', 'any-type', '--tended', 'tometo/any-type@1a2b3c4', '--check'];

  const results = ['C:\\Users\\ada\\repo\\eslint.config.mjs', '~/eslint.config.mjs', '../eslint.config.mjs'].map(
    (check) => cli(dir, [...tended, check]),
  );

  assert.deepEqual(
    results.map((result) => [result.status, result.stderr]),
    Array.from({ length: 3 }, () => [2, 'weeds close-class: --check must be a repository-relative path\n']),
  );
  assert.equal(logFiles(dir).size, 1);
});

test('a tend close takes a whole class: close by id refuses --tended and leaves the class untended', (t) => {
  const dir = checkout(t);
  const target = idOf(
    cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']).stdout,
  );

  const result = cli(dir, ['close', '--id', target, '--tended', 'tometo/any-type@1a2b3c4', '--check', 'tsconfig.json']);
  const next = cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);

  assert.deepEqual(
    [result.status, result.stderr],
    [2, 'weeds close: --tended closes a whole class; use close-class --class <class>\n'],
  );
  assert.match(next.stdout, /^added /);
});

test('a close refuses a reason or check holding a control character, which later output would print raw', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  const closeClass = ['close-class', '--class', 'any-type'];

  const results = [
    cli(dir, [...closeClass, '--tended', 'tometo/any-type@1a2b3c4', '--check', 'eslint.config.mjs\nadded deadbeef00']),
    cli(dir, [...closeClass, '--one-off', 'generated\tcode']),
  ];

  assert.deepEqual(
    results.map((result) => [result.status, result.stderr]),
    [
      [2, 'weeds close-class: --check must be one line of text without control characters\n'],
      [2, 'weeds close-class: --one-off must be one line of text without control characters\n'],
    ],
  );
  assert.equal(logFiles(dir).size, 1);
});

test('close-class refuses a class that is not kebab-case, so its control characters never reach the output', () => {
  assert.equal(
    parseCloseFlags('close-class', { class: 'any-type\u001b[2J', keep: 'on purpose' }),
    '--class must be kebab-case',
  );
});

test('close refuses an id holding a control character, which its output would print raw', () => {
  assert.equal(
    parseCloseFlags('close', { id: 'abc\u001b[2J', keep: 'on purpose' }),
    '--id must be one line of text without control characters',
  );
});

test("close's flag check refuses an empty or blank id as a usage error", () => {
  assert.deepEqual(
    ['', ' '].map((id) => parseCloseFlags('close', { id, keep: 'on purpose' })),
    Array(2).fill('needs --id and exactly one of --tended, --one-off or --keep'),
  );
});

test('close refuses --class beside --id rather than drop it', () => {
  assert.equal(
    parseCloseFlags('close', { id: 'abc', class: 'any-type', keep: 'on purpose' }),
    '--class goes with close-class; close takes --id alone',
  );
});

test('--baselined goes with a tended close-class only, and holds weed ids separated by commas', () => {
  const tended = { class: 'any-type', tended: 'tometo/any-type@abc1234', check: ['eslint.config.mjs'] };

  assert.deepEqual(
    [
      parseCloseFlags('close', { id: 'abc', keep: 'on purpose', baselined: 'def' }),
      parseCloseFlags('close-class', { class: 'any-type', 'one-off': 'generated', baselined: 'def' }),
      ...['', 'abc,', 'abc,,def', 'abc def', 'abc\u001b[2J'].map((baselined) =>
        parseCloseFlags('close-class', { ...tended, baselined }),
      ),
    ],
    [
      '--baselined goes with close-class --tended only',
      '--baselined goes with close-class --tended only',
      ...Array.from({ length: 5 }, () => '--baselined must be weed ids separated by commas'),
    ],
  );
});

test('a tended close-class refuses a --check path holding ", ", which joins several checks in the close', () => {
  assert.equal(
    parseCloseFlags('close-class', {
      class: 'any-type',
      tended: 'tometo/any-type@abc1234',
      check: ['checks/a, b.mjs'],
    }),
    '--check must not hold ", ", which separates the checks of one close',
  );
});

test('a tended close-class refuses a --check whose plain form is a drive or home path, though ./ or .\\ hid it', () => {
  const closing = (check: string) =>
    parseCloseFlags('close-class', { class: 'any-type', tended: 'tometo/any-type@abc1234', check: [check] });

  assert.deepEqual(
    ['./~/a.mjs', String.raw`.\d:\x.mjs`].map(closing),
    Array.from({ length: 2 }, () => '--check must be a repository-relative path'),
  );
});

test('a tended close-class refuses its check files when any one of them is wrong, not only when all are', () => {
  const closing = (check: readonly string[]) =>
    parseCloseFlags('close-class', { class: 'any-type', tended: 'tometo/any-type@abc1234', check: [...check] });

  assert.deepEqual(
    [
      closing(['eslint.config.mjs', '']),
      closing(['eslint.config.mjs', '../b.mjs']),
      closing(['eslint.config.mjs', 'checks/a, b.mjs']),
      closing(['eslint.config.mjs', 'checks/a\u0007.mjs']),
    ],
    [
      '--tended needs --check <where the check lives>',
      '--check must be a repository-relative path',
      '--check must not hold ", ", which separates the checks of one close',
      '--check must be one line of text without control characters',
    ],
  );
});

test('a tended close-class records a --check given twice once', () => {
  const closing = parseCloseFlags('close-class', {
    class: 'any-type',
    tended: 'tometo/any-type@abc1234',
    check: ['eslint.config.mjs', 'checks/a.mjs', 'eslint.config.mjs'],
  });

  assert.deepEqual(typeof closing === 'string' ? closing : closing.check, ['eslint.config.mjs', 'checks/a.mjs']);
});

test('a tended close-class records a --check spelled two ways once, in its plain form', () => {
  const closing = parseCloseFlags('close-class', {
    class: 'any-type',
    tended: 'tometo/any-type@abc1234',
    check: ['./checks/a.mjs', 'checks//a.mjs', 'checks/a.mjs'],
  });

  assert.deepEqual(typeof closing === 'string' ? closing : closing.check, ['checks/a.mjs']);
});

test('close-class refuses --id beside --class rather than drop it', () => {
  assert.equal(
    parseCloseFlags('close-class', { id: 'abc', class: 'any-type', keep: 'on purpose' }),
    '--id goes with close; close-class takes --class alone',
  );
});

test('a close-class under a claim whose class has nothing open any more exits 1 and names its target', (t) => {
  const dir = checkout(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  assert.equal(cli(dir, ['claim', '--class', 'any-type']).status, 0);
  cli(dir, ['close', '--id', weedId('any-type', 'src/a.ts:1', 'census:any-type'), '--one-off', 'fixed by hand']);

  const result = cli(dir, ['close-class', '--class', 'any-type', '--one-off', 'generated code']);

  assert.equal(result.status, 1);
  assert.equal(result.stderr, 'weeds close-class: nothing open for any-type\n');
});

test('a close by id that finds nothing open exits 1 and names the id', (t) => {
  const dir = checkout(t);

  const result = cli(dir, ['close', '--id', '0123456789', '--one-off', 'generated code']);

  assert.deepEqual([result.status, result.stderr], [1, 'weeds close: nothing open for 0123456789\n']);
});

test('closing a class of several weeds appends one close event naming each weed', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);

  const closed = closeUnderClaim(dir, ['close-class', '--class', 'any-type', '--one-off', 'generated code']);

  assert.equal(closed.stdout, 'closed 2; local\n');
  assert.deepEqual(
    [...logFiles(dir).values()].flatMap((event) => (event['op'] === 'close' ? [event['ids']] : [])),
    [[weedId('any-type', 'src/a.ts:1', 'census:any-type'), weedId('any-type', 'src/b.ts:1', 'census:any-type')]],
  );
});

test('a tended close-class leaves the weeds named in --baselined open and closes the rest', (t) => {
  const dir = checkout(t);
  const weeds = ['src/a.ts:1', 'src/b.ts:1', 'src/c.ts:1'].map((where) => {
    cli(dir, ['add', '--class', 'any-type', '--where', where, '--source', 'census:any-type']);

    return weedId('any-type', where, 'census:any-type');
  });
  const [, b = '', c = ''] = weeds;
  const by = tendedBy(dir, 'any-type', {
    'eslint.config.mjs': "export default [{ files: ['src/b.ts', 'src/c.ts'], rules: {} }];\n",
  });

  const closed = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
    '--baselined',
    `${b},${c}`,
  ]);
  const open = cli(dir, ['list', '--class', 'any-type'])
    .stdout.split('\n')
    .filter((row) => row !== '')
    .map((row) => row.split(' ')[0]);

  assert.deepEqual([closed.status, closed.stdout, open], [0, 'closed 1; local\n', [b, c]]);
});

test('a tended close-class takes a --baselined weed whose file one of its --check files names', (t) => {
  const dir = checkout(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  const by = tendedBy(dir, 'any-type', {
    'eslint.config.mjs': 'export default [];\n',
    'checks/baseline.json': '["src/b.ts"]\n',
  });

  const closed = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
    '--check',
    'checks/baseline.json',
    '--baselined',
    weedId('any-type', 'src/b.ts:1', 'census:any-type'),
  ]);

  assert.deepEqual([closed.status, closed.stderr, closed.stdout], [0, '', 'closed 1; local\n']);
});

test('a tended close-class refuses a --baselined weed whose file no --check file names, and closes nothing', (t) => {
  const dir = checkout(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  const b = weedId('any-type', 'src/b.ts:1', 'census:any-type');
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': "export default [{ ignores: ['src/c.ts'] }];\n" });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
    '--baselined',
    b,
  ]);

  assert.deepEqual(
    [result.status, result.stderr, cli(dir, ['list']).stdout.split('\n').length - 1],
    [1, `weeds close-class: ${b} is in no baseline: no --check file at ${by} names src/b.ts\n`, 2],
  );
});

test('a tended close-class refuses a --baselined weed whose path a --check file holds only inside a longer path', (t) => {
  const dir = checkout(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  const b = weedId('any-type', 'src/b.ts:1', 'census:any-type');
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': "export default [{ ignores: ['lib/src/b.tsx'] }];\n" });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
    '--baselined',
    b,
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [1, `weeds close-class: ${b} is in no baseline: no --check file at ${by} names src/b.ts\n`],
  );
});

interface BaselinedClose {
  readonly weedClass?: string;
  readonly duplicates?: Readonly<Record<string, readonly string[]>>;
  readonly base: Readonly<Record<string, string>>;
  readonly bed: Readonly<Record<string, string>>;
  // Committed on the checkout after the bed forked.
  readonly head?: Readonly<Record<string, string>>;
  // The weed `src/a.ts:1` is held; this one is baselined.
  readonly baselined: string;
}

// A tended close of src/a.ts:1 and the baselined weed, with a census of `duplicates` taken at the base.
function baselinedClose(t: TestContext, setup: BaselinedClose) {
  const { weedClass = 'duplicate-function', duplicates = { later: ['src/a.ts', 'src/b.ts'] } } = setup;
  const dir = checkout(t);
  const base = commit(dir, setup.base);
  writeCensusText(dir, censusText(base, { duplicates }));

  // With no --census, as the tend pass adds, so the adds record no name.
  for (const where of ['src/a.ts:1', setup.baselined]) {
    cli(dir, ['add', '--class', weedClass, '--where', where, '--source', 'census:duplicate']);
  }

  const id = weedId(weedClass, setup.baselined, 'census:duplicate');
  const by = tendedBy(dir, weedClass, { 'checks/baseline.json': '["src/b.ts"]\n', ...setup.bed });

  if (setup.head !== undefined) {
    commit(dir, setup.head);
  }

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    weedClass,
    '--tended',
    by,
    '--check',
    'checks/baseline.json',
    '--baselined',
    id,
  ]);

  return { id, by, result: [result.status, result.stderr, result.stdout] };
}

const laterTwice = {
  'src/a.ts': 'export function later(): void {}\n',
  'src/b.ts': 'export function later(): void {}\n',
};

function addedNames(dir: string): readonly unknown[] {
  return [...logFiles(dir).values()].filter((event) => event['op'] === 'add').map((event) => event['name']);
}

// A checkout whose src/a.ts and src/b.ts both hold `text`, with a census of that commit in which both define the
// duplicate names later and share.
function twoNamesCensused(t: TestContext, text: string): { readonly dir: string; readonly census: string } {
  const dir = checkout(t);
  const census = commit(dir, { 'src/a.ts': text, 'src/b.ts': text });
  writeCensusText(
    dir,
    censusText(census, { duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] } }),
  );

  return { dir, census };
}

// A duplicate-function add of `where`, as a seed pass makes it, naming the census its lines are numbered on.
function addDuplicate(dir: string, where: string, census: string): void {
  cli(dir, [
    'add',
    '--class',
    'duplicate-function',
    '--where',
    where,
    '--source',
    'census:duplicate',
    '--census',
    census,
  ]);
}

const laterThenShare = 'export function later(): void {}\nexport function share(): void {}\n';

test('a duplicate-function weed added on a line records the census name that line defines', (t) => {
  const { dir, census } = twoNamesCensused(t, 'export function share(): void {}\nexport function later(): void {}\n');

  addDuplicate(dir, 'src/a.ts:2', census);

  assert.deepEqual(addedNames(dir), ['later']);
});

test('a weed of another class added on a line that defines a census duplicate name records no name', (t) => {
  const { dir, census } = twoNamesCensused(t, laterThenShare);

  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type', '--census', census]);

  assert.deepEqual(addedNames(dir), [undefined]);
});

test('an add with no --census records no name, as its line is numbered on the base and not on the census', (t) => {
  const { dir } = twoNamesCensused(t, laterThenShare);

  cli(dir, ['add', '--class', 'duplicate-function', '--where', 'src/a.ts:1', '--source', 'census:duplicate']);

  assert.deepEqual(addedNames(dir), [undefined]);
});

test('an add reads the line at the census commit, as the census numbers lines, though HEAD moved on', (t) => {
  const { dir, census } = twoNamesCensused(t, laterThenShare);
  commit(dir, { 'src/a.ts': 'export function share(): void {}\nexport function later(): void {}\n' });

  addDuplicate(dir, 'src/a.ts:1', census);

  assert.deepEqual(addedNames(dir), ['later']);
});

test('a tended close-class holds a weed by the name it recorded, though its line moved before the bed forked', (t) => {
  const { dir, census } = twoNamesCensused(t, laterThenShare);
  addDuplicate(dir, 'src/a.ts:1', census);
  commit(dir, { 'src/a.ts': `// moved\n${laterThenShare}` });
  const by = tendedBy(dir, 'duplicate-function', {
    'checks/baseline.json': '["src/a.ts", "src/b.ts"]\n',
    'src/a.ts': '// moved\nexport function afterDelay(): void {}\nexport function share(): void {}\n',
  });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'duplicate-function',
    '--tended',
    by,
    '--check',
    'checks/baseline.json',
  ]);

  assert.deepEqual([result.status, result.stderr, result.stdout], [0, '', 'closed 1; local\n']);
});

test('a tended close-class refuses a --baselined duplicate-function weed whose copy the bed renamed away', (t) => {
  const { id, by, result } = baselinedClose(t, {
    base: laterTwice,
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a tended close-class keeps open a --baselined duplicate-function weed whose file at the bed still defines it', (t) => {
  const { result } = baselinedClose(t, {
    base: laterTwice,
    bed: { 'src/b.ts': 'import x from "x";\n\nexport function later(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a tended close-class refuses to close a held duplicate-function weed whose file a check names and still defines', (t) => {
  const { by, result } = baselinedClose(t, {
    base: laterTwice,
    bed: { 'checks/baseline.json': '["src/a.ts", "src/b.ts"]\n' },
    baselined: 'src/b.ts:1',
  });
  const held = weedId('duplicate-function', 'src/a.ts:1', 'census:duplicate');

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${held} keeps a copy at ${by}: src/a.ts still defines later, and a --check file names it\n`,
    '',
  ]);
});

test('a held weed that keeps copies of two names has both named in the refusal', (t) => {
  const twoNames = 'export function later(): void {}\nexport function share(): void {}\n';
  const { by, result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] },
    // Line 1 defines neither name, so the weed covers both.
    base: { 'src/a.ts': `// a\n${twoNames}`, 'src/b.ts': twoNames },
    bed: { 'checks/baseline.json': '["src/a.ts", "src/b.ts"]\n' },
    baselined: 'src/b.ts',
  });
  const held = weedId('duplicate-function', 'src/a.ts:1', 'census:duplicate');

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${held} keeps a copy at ${by}: src/a.ts still defines later, share, and a --check file names it\n`,
    '',
  ]);
});

test('a tended close-class holds a duplicate-function weed whose file a check names once the bed renamed its copy', (t) => {
  const { result } = baselinedClose(t, {
    base: laterTwice,
    bed: {
      'checks/baseline.json': '["src/a.ts", "src/b.ts"]\n',
      'src/a.ts': 'export function afterDelay(): void {}\n',
    },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a tended close-class holds the shared definition once the bed made its group import it, though a check names its file', (t) => {
  const { result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/c.ts', 'src/d.ts'] },
    base: { ...laterTwice, 'src/c.ts': 'export function share(): void {}\n' },
    bed: {
      'checks/baseline.json': '["src/a.ts", "src/c.ts"]\n',
      'src/b.ts': 'import { later } from "./a.ts";\n\nexport const b = later;\n',
    },
    baselined: 'src/c.ts',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a tended close-class refuses a baselined duplicate-function weed queued by path whose names the bed removed', (t) => {
  const { id, by, result } = baselinedClose(t, {
    base: laterTwice,
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\n' },
    baselined: 'src/b.ts',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a weed queued by path in a file of two duplicate names stays baselined while the bed keeps one of them', (t) => {
  const twoNames = 'export function later(): void {}\nexport function share(): void {}\n';
  const { result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] },
    base: { 'src/a.ts': twoNames, 'src/b.ts': twoNames },
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\nexport function share(): void {}\n' },
    baselined: 'src/b.ts',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a weed on the line of one of two duplicate names is refused when the bed renames that one', (t) => {
  const twoNames = 'export function share(): void {}\nexport function later(): void {}\n';
  const { id, by, result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] },
    base: { 'src/a.ts': twoNames, 'src/b.ts': twoNames },
    bed: { 'src/b.ts': 'export function share(): void {}\nexport function afterDelay(): void {}\n' },
    baselined: 'src/b.ts:2',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a weed on a line whose add recorded no name is refused by the name its line defines where the bed forked, though HEAD moved on', (t) => {
  const twoNames = 'export function later(): void {}\nexport function share(): void {}\n';
  const { id, by, result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] },
    base: { 'src/a.ts': twoNames, 'src/b.ts': twoNames },
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\nexport function share(): void {}\n' },
    head: { 'src/b.ts': 'export function share(): void {}\nexport function later(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a weed queued by path whose names the bed all removed is refused with every name', (t) => {
  const twoNames = 'export function later(): void {}\nexport function share(): void {}\n';
  const { id, by, result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] },
    base: { 'src/a.ts': twoNames, 'src/b.ts': twoNames },
    bed: { 'src/b.ts': 'export const b = 1;\n' },
    baselined: 'src/b.ts',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later, share\n`,
    '',
  ]);
});

test('a weed queued by path is refused when the bed renames its name to a duplicate name of other files', (t) => {
  const { id, by, result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], zed: ['src/c.ts', 'src/d.ts'] },
    base: laterTwice,
    bed: { 'src/b.ts': 'export function zed(): void {}\n' },
    baselined: 'src/b.ts',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a duplicate-function weed whose file is in no group of the census stays baselined', (t) => {
  const { result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/c.ts'] },
    base: laterTwice,
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a baselined duplicate-function weed whose file the bed does not hold is refused', (t) => {
  const { id, by, result } = baselinedClose(t, {
    base: { 'src/a.ts': 'export function later(): void {}\n' },
    bed: {},
    baselined: 'src/b.ts',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a bed file that opens with a byte order mark still defines the name on its first line', (t) => {
  const { result } = baselinedClose(t, {
    base: laterTwice,
    bed: { 'src/b.ts': '\u{FEFF}export function later(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a tended close-class of another class leaves its baselined weed open whatever the bed renamed', (t) => {
  const { result } = baselinedClose(t, {
    weedClass: 'any-type',
    base: laterTwice,
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a tended close-class refuses a --baselined id that is no open weed of the class, and closes nothing', (t) => {
  const dir = checkout(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'hollow-assertion', '--where', 'src/b.ts:1', '--source', 'census:x']);
  const other = weedId('hollow-assertion', 'src/b.ts:1', 'census:x');
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': 'export default [];\n' });

  const results = ['0123456789', other].map((id) =>
    closeUnderClaim(dir, [
      'close-class',
      '--class',
      'any-type',
      '--tended',
      by,
      '--check',
      'eslint.config.mjs',
      '--baselined',
      id,
    ]),
  );

  assert.deepEqual(
    [results.map(({ status, stderr }) => [status, stderr]), cli(dir, ['list']).stdout.split('\n').length - 1],
    [
      [
        [1, 'weeds close-class: 0123456789 is no open weed of any-type\n'],
        [1, `weeds close-class: ${other} is no open weed of any-type\n`],
      ],
      2,
    ],
  );
});

test('a tended close-class that baselines every open weed is refused: its check holds none of them', (t) => {
  const dir = checkout(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': "export default [{ ignores: ['src/a.ts'] }];\n" });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
    '--baselined',
    weedId('any-type', 'src/a.ts:1', 'census:any-type'),
  ]);

  assert.deepEqual(
    [result.status, result.stderr, cli(dir, ['list']).stdout.split('\n').length - 1],
    [1, 'weeds close-class: every open weed of any-type is baselined; the check holds none of them\n', 1],
  );
});

test('add says which flag is wrong', (t) => {
  const dir = checkout(t);

  const result = cli(dir, ['add', '--class', 'any-type', '--source', 'census:any-type']);

  assert.equal(result.status, 2);
  assert.equal(result.stderr, 'weeds add: --where must not be empty\n');
});

test('add refuses a --census that is not a full commit id, as git would read an option or a ref there', (t) => {
  const dir = checkout(t);

  const result = cli(dir, [
    'add',
    '--class',
    'any-type',
    '--where',
    'src/a.ts:1',
    '--source',
    'census:x',
    '--census',
    'HEAD',
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [2, 'weeds add: --census must be the full commit id census.ts printed\n'],
  );
});

test('list prints each open weed as id, class, place, source and note, and --class keeps one class', (t) => {
  const dir = checkout(t);
  const id = idOf(
    cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']).stdout,
  );
  cli(dir, ['add', '--class', 'todo-marker', '--where', 'src/b.ts:2', '--source', 'commit:abc1234', '--note', 'later']);

  const listed = cli(dir, ['list', '--class', 'any-type']);
  const all = cli(dir, ['list']).stdout.trimEnd().split('\n');

  assert.equal(listed.status, 0);
  assert.equal(listed.stdout, `${id} any-type src/a.ts:1 [census:any-type] \n`);
  assert.equal(all.length, 2);
  assert.match(all[1] ?? '', / todo-marker src\/b\.ts:2 \[commit:abc1234\] later$/);
});

test('a word after the command is a usage error and queues nothing', (t) => {
  const dir = planted(t);

  const result = cli(dir, ['add', 'any-type', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x']);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /^usage: weeds\.ts/);
  assert.equal(logFiles(dir).size, 0);
});

test('a weed added in one process is seen in another, run from anywhere in the checkout', (t) => {
  const dir = planted(t);
  const add = [script, 'add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type'];

  const first = spawnSync(process.execPath, add, { cwd: dir, encoding: 'utf8' });
  const again = spawnSync(process.execPath, add, { cwd: join(dir, 'src'), encoding: 'utf8' });

  assert.deepEqual(
    [first.stdout, again.stdout],
    [
      `added ${weedId('any-type', 'src/a.ts:1', 'census:any-type')}\n`,
      `seen ${weedId('any-type', 'src/a.ts:1', 'census:any-type')}\n`,
    ],
  );
});

test('an event file the log cannot read is skipped and named, and the rest of the queue still lists', (t) => {
  const dir = planted(t);
  const id = idOf(cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x']).stdout);
  writeToLogByHand(dir, 'events/ab/abc.json', 'not json');

  const listed = cli(dir, ['list']);

  assert.deepEqual(
    [listed.status, listed.stdout, listed.stderr],
    [0, `${id} any-type src/a.ts:1 [census:x] \n`, 'weeds: skipped events/ab/abc.json: not JSON\n'],
  );
});

test('a skipped event file whose path breaks or reorders a line is named with those characters escaped', (t) => {
  const dir = planted(t);
  writeToLogByHand(dir, 'events/ab/a b‮.json', 'not json');

  const listed = cli(dir, ['list']);

  assert.equal(listed.stderr, 'weeds: skipped events/ab/a\\u{2028}b\\u{202e}.json: not JSON\n');
});

test('a command that fails after reading the log still names the event files it skipped', (t) => {
  const dir = planted(t);
  writeToLogByHand(dir, 'events/ab/abc.json', 'not json');
  writeFileSync(join(dir, '.git', 'refs', 'tometo', 'log.lock'), '');

  const added = cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x']);

  assert.equal(added.status, 2);
  assert.match(
    added.stderr,
    /^weeds: skipped events\/ab\/abc\.json: not JSON\nweeds: git fast-import refs\/tometo\/log: .*cannot lock ref/s,
  );
});

test('a log in a newer format is refused with exit 2, and nothing is added to it', (t) => {
  const dir = planted(t);
  writeToLogByHand(dir, 'garden.json', '{"format":2}');

  const added = cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x']);

  assert.deepEqual(
    [added.status, added.stderr, logFiles(dir).size],
    [2, 'weeds: refs/tometo/log is in format 2, which this version cannot read; update tometo\n', 0],
  );
});

test('a close of a class another writer holds a claim on exits 1, names the holder and writes nothing', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x']);
  const uuid = '0f3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6';
  const at = new Date();
  const until = new Date(at.getTime() + 60 * 60 * 1000).toISOString();
  const claim = {
    op: 'claim',
    uuid,
    clock: 2,
    at: at.toISOString(),
    class: 'any-type',
    writer: 'w',
    holder: 'ci on runner',
    until,
  };
  writeToLogByHand(dir, `events/0f/${uuid}.json`, JSON.stringify(claim));

  const result = cli(dir, ['close-class', '--class', 'any-type', '--one-off', 'generated code']);

  assert.deepEqual(
    [result.status, result.stderr, logFiles(dir).size],
    [1, `weeds close-class: any-type is claimed by ci on runner until ${until}\n`, 2],
  );
});

test('an unknown command prints the usage line', (t) => {
  const result = cli(checkout(t), ['prune']);

  assert.equal(result.status, 2);
  assert.match(
    result.stderr,
    /^usage: weeds\.ts add\|lines\|decline\|close\|close-class\|claim\|release\|groups\|list/,
  );
});

test('a usage error in a repository with no garden names the usage error, not the missing garden', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });

  const results = [cli(dir, ['prune']), cli(dir, ['groups', '--min', '0'])];

  assert.deepEqual(
    results.map(({ status, stderr }) => [status, stderr]),
    [
      [
        2,
        'usage: weeds.ts add|lines|decline|close|close-class|claim|release|groups|list ... (see the header of weeds.ts)\n',
      ],
      [2, 'weeds groups: --min must be a whole number of at least 1, got 0\n'],
    ],
  );
});

test('add takes a note that only looks like a path of this machine: a longer folder name, or a home folder at the root', (t) => {
  const dir = planted(t);
  const add = (where: string, note: string) =>
    cli(dir, ['add', '--class', 'any-type', '--where', where, '--source', 'census:any-type', '--note', note]).status;

  homeAt(t, join(sep, 'ada'));
  const longer = add('src/a.ts:1', `copied from ${join(sep, 'adams', 'notes.txt')}`);
  homeAt(t, parse(dir).root);
  const root = add('src/b.ts:1', `built in ${parse(dir).root}tmp, see https://example.com/x`);

  assert.deepEqual([longer, root], [0, 0]);
});

test("close-class refuses a reason holding the checkout's path, in any case and with either slash", (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  assert.equal(cli(dir, ['claim', '--class', 'any-type']).status, 0);
  const flipped = (path: string): string =>
    path.includes('\\') ? path.replaceAll('\\', '/') : path.replaceAll('/', '\\');

  const upperCased = flipped(realpathSync.native(dir)).toUpperCase();
  const lowerCased = flipped(realpathSync.native(dir)).toLowerCase();
  // A home folder that holds neither, as the temporary folders may lie in the real one.
  homeAt(t, join(sep, 'elsewhere'));

  const results = [
    cli(dir, ['close-class', '--class', 'any-type', '--keep', `generated into ${upperCased}`]),
    cli(dir, ['close-class', '--class', 'any-type', '--one-off', `only in ${lowerCased}/beds`]),
  ];

  assert.deepEqual(
    [...results.map((result) => [result.status, result.stderr]), logFiles(dir).size],
    [
      ...Array.from({ length: 2 }, () => [
        2,
        'weeds: the by holds a path on this machine; the queue is shared with the repository, so write paths repository-relative\n',
      ]),
      2,
    ],
  );
});

test("add refuses a note holding the checkout's path with its backslashes escaped, as JSON writes it", (t) => {
  const dir = planted(t);
  homeAt(t, join(sep, 'elsewhere'));
  const escaped = realpathSync.native(dir).replaceAll(/[\\/]/g, '\\\\');

  const result = cli(dir, [
    'add',
    '--class',
    'any-type',
    '--where',
    'src/a.ts:1',
    '--source',
    'census:any-type',
    '--note',
    `{ "root": "${escaped}\\\\src" }`,
  ]);

  assert.deepEqual(
    [result.status, result.stderr, logFiles(dir).size],
    [
      2,
      'weeds: the note holds a path on this machine; the queue is shared with the repository, so write paths repository-relative\n',
      0,
    ],
  );
});

test("add refuses a note holding a drive's folder in Git Bash's form, /<drive>/ in place of <drive>:\\", (t) => {
  const dir = planted(t);
  homeAt(t, 'Q:\\Users\\gardener');

  const result = cli(dir, [
    'add',
    '--class',
    'any-type',
    '--where',
    'src/a.ts:1',
    '--source',
    'census:any-type',
    '--note',
    'copied from /q/Users/gardener/notes.txt',
  ]);

  assert.deepEqual(
    [result.status, result.stderr, logFiles(dir).size],
    [
      2,
      'weeds: the note holds a path on this machine; the queue is shared with the repository, so write paths repository-relative\n',
      0,
    ],
  );
});

test("add refuses a note holding a drive's folder in WSL's form, /mnt/<drive>/ in place of <drive>:\\", (t) => {
  const dir = planted(t);
  homeAt(t, 'Q:\\Users\\gardener');

  const result = cli(dir, [
    'add',
    '--class',
    'any-type',
    '--where',
    'src/a.ts:1',
    '--source',
    'census:any-type',
    '--note',
    'copied from /mnt/q/Users/gardener/notes.txt',
  ]);

  assert.deepEqual(
    [result.status, result.stderr, logFiles(dir).size],
    [
      2,
      'weeds: the note holds a path on this machine; the queue is shared with the repository, so write paths repository-relative\n',
      0,
    ],
  );
});

test("add refuses a note holding a drive's folder in Cygwin's form, /cygdrive/<drive>/ in place of <drive>:\\", (t) => {
  const dir = planted(t);
  homeAt(t, 'Q:\\Users\\gardener');

  const result = cli(dir, [
    'add',
    '--class',
    'any-type',
    '--where',
    'src/a.ts:1',
    '--source',
    'census:any-type',
    '--note',
    'copied from /cygdrive/q/Users/gardener/notes.txt',
  ]);

  assert.deepEqual(
    [result.status, result.stderr, logFiles(dir).size],
    [
      2,
      'weeds: the note holds a path on this machine; the queue is shared with the repository, so write paths repository-relative\n',
      0,
    ],
  );
});

test("add takes a note whose repository path holds the home folder's name inside it, as a home of /root holds src/root", (t) => {
  const dir = planted(t);
  homeAt(t, '/root');

  const result = cli(dir, [
    'add',
    '--class',
    'any-type',
    '--where',
    'src/a.ts:1',
    '--source',
    'census:any-type',
    '--note',
    'mirrors src/root/a.ts',
  ]);

  assert.deepEqual([result.status, result.stderr, logFiles(dir).size], [0, '', 1]);
});

test("add refuses a note holding this machine's home folder and writes nothing", (t) => {
  const dir = planted(t);

  const result = cli(dir, [
    'add',
    '--class',
    'any-type',
    '--where',
    'src/a.ts:1',
    '--source',
    'census:any-type',
    '--note',
    `copied from ${homedir()}${sep}notes.txt`,
  ]);

  assert.deepEqual(
    [result.status, result.stderr, logFiles(dir).size],
    [
      2,
      'weeds: the note holds a path on this machine; the queue is shared with the repository, so write paths repository-relative\n',
      0,
    ],
  );
});
