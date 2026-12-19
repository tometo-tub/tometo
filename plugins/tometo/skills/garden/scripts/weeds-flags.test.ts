// Run: node --test weeds-flags.test.ts
// The checks weeds.ts runs on an add's values and on a close's flags before it opens the garden.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addInput } from './test-weeds.ts';
import { parseCloseFlags, validateAdd } from './weeds.ts';

test('validation refuses a bad class, an empty place, a source without a kind, and a layer out of range', () => {
  assert.equal(validateAdd(addInput()), null);
  assert.match(validateAdd(addInput({ class: 'Bad Class' })) ?? '', /kebab/);
  assert.match(validateAdd(addInput({ where: ' ' })) ?? '', /where/);
  assert.match(validateAdd(addInput({ source: 'abc1234' })) ?? '', /kind/);
  assert.match(validateAdd(addInput({ layer: 7 })) ?? '', /layer/);
});

test('validation refuses a repeated-lesson whose source is not a record, naming the class to queue under', () => {
  assert.equal(
    validateAdd(addInput({ class: 'repeated-lesson', source: 'commit:a366e49b' })),
    "--class repeated-lesson takes --source lesson:<path>:<line>, a record that holds the lesson; queue a clean-up that did not hold under the mistake's own class",
  );
});

test('validation takes a repeated-lesson whose source is a lesson record', () => {
  assert.equal(validateAdd(addInput({ class: 'repeated-lesson', source: 'lesson:docs/lessons.md:12' })), null);
});

test('validation refuses a place, source or note holding a control character, which list would print raw', () => {
  assert.deepEqual(
    [
      validateAdd(addInput({ where: 'src/a.ts:1\nadded deadbeef00' })),
      validateAdd(addInput({ source: 'commit:abc1234\r' })),
      validateAdd(addInput({ note: 'cast\tto any' })),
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
    [validateAdd(addInput({ note: 'a'.repeat(601) })), validateAdd(addInput({ note: 'a'.repeat(600) }))],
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
      ...shapes.map((shape) => validateAdd(addInput({ note: `the config holds ${shape} in clear` }))),
      validateAdd(addInput({ note: `copied in commit ${'a'.repeat(40)} from the old retry wrapper` })),
    ],
    [...shapes.map(() => refusal), null],
  );
});

test('validation takes a note naming a key prefix with too little after it to be a key', () => {
  const notes = ['ghp_a1', 'github_pat_a1', 'AKIA1234', 'sk-learn'].map((word) => `the docs mention ${word} here`);

  assert.deepEqual(
    notes.map((note) => validateAdd(addInput({ note }))),
    notes.map(() => null),
  );
});

test('validation also refuses line and paragraph separators and bidirectional controls', () => {
  assert.deepEqual(
    [0x2028, 0x2029, 0x202e].map((codePoint) =>
      validateAdd(addInput({ note: `cast${String.fromCodePoint(codePoint)}to any` })),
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
    ].map((where) => validateAdd(addInput({ where }))),
    Array.from({ length: 4 }, () => '--where must be a repository-relative path'),
  );
});

test('validation takes a one-letter root file with a line, which no drive path looks like', () => {
  assert.deepEqual(
    ['a:1', 'b:12', 'C:foo', 'c:1x'].map((where) => validateAdd(addInput({ where }))),
    [null, null, '--where must be a repository-relative path', '--where must be a repository-relative path'],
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
    ].map((where) => validateAdd(addInput({ where }))),
    [...Array.from({ length: 5 }, () => '--where must be a repository-relative path'), null, null],
  );
});

test('validation refuses a --where that ends at a parent folder, with nothing after the two dots', () => {
  assert.deepEqual(
    ['..', 'src/..', 'src\\..'].map((where) => validateAdd(addInput({ where }))),
    Array.from({ length: 3 }, () => '--where must be a repository-relative path'),
  );
});

test('validation refuses a lesson source whose path is not repository-relative, and leaves other kinds alone', () => {
  assert.deepEqual(
    ['lesson:/home/ada/notes.md', 'lesson:../notes.md', 'lesson:docs/notes.md', 'commit:/abc'].map((source) =>
      validateAdd(addInput({ source })),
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
      validateAdd(addInput({ where: `src/mi${nonJoiner}khaham.ts:1` })),
      validateAdd(addInput({ note: `copied from the ${joiner} sequence` })),
    ],
    [null, null],
  );
});

test('validation takes layers 1 and 6, refuses 0 and 1.5, and matches the whole class and source', () => {
  assert.equal(validateAdd(addInput({ layer: 1 })), null);
  assert.equal(validateAdd(addInput({ layer: 6 })), null);
  assert.match(validateAdd(addInput({ layer: 0 })) ?? '', /layer/);
  assert.match(validateAdd(addInput({ layer: 1.5 })) ?? '', /layer/);
  assert.match(validateAdd(addInput({ class: 'any-type!' })) ?? '', /kebab/);
  assert.match(validateAdd(addInput({ source: 'see commit:abc' })) ?? '', /kind/);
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

test('a close refuses a --keep reason past 600 characters, which the shared queue would publish, and takes one of 600', () => {
  assert.deepEqual(
    [
      parseCloseFlags('close', { id: 'abc', keep: 'a'.repeat(601) }),
      typeof parseCloseFlags('close', { id: 'abc', keep: 'a'.repeat(600) }),
    ],
    ['--keep must be one sentence of at most 600 characters: the queue is shared with the repository', 'object'],
  );
});

test('a close-class refuses a --one-off reason holding a key or token, naming the flag it came in', () => {
  // Built from parts, so no secret scanner reads this file as holding a key.
  const key = ['AK', 'IA', 'ABCD2345'.repeat(2)].join('');

  assert.equal(
    parseCloseFlags('close-class', { class: 'any-type', 'one-off': `generated with ${key}` }),
    '--one-off holds what looks like a key or token; the queue is shared with the repository, so name it in words',
  );
});

test('a tended close-class checks --tended as a bed, not as a sentence of at most 600 characters', () => {
  const by = 'x'.repeat(601);

  assert.equal(
    parseCloseFlags('close-class', { class: 'any-type', tended: by, check: ['eslint.config.mjs'] }),
    `--tended must be tometo/any-type@<commit>, got ${by}`,
  );
});

test('close-class refuses --id beside --class rather than drop it', () => {
  assert.equal(
    parseCloseFlags('close-class', { id: 'abc', class: 'any-type', keep: 'on purpose' }),
    '--id goes with close; close-class takes --class alone',
  );
});
