// Run: node --test store-machine-paths.test.ts
// The store refuses an event that holds a path on this machine, as weeds.ts add and close write them.
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, parse, sep } from 'node:path';
import { test } from 'node:test';
import { planted } from './test-garden.ts';
import { logFiles } from './test-log.ts';
import { cli, homeAt } from './test-weeds.ts';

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
