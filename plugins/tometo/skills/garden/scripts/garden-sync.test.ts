import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { censusRef } from './store-census.ts';
import { commit, fixtureGit, repo } from './test-repo.ts';
import { logFiles, writeToLogByHand } from './test-log.ts';
import { bareRemote, pendCensus, planted, remoteHook, sharedPair, runGarden } from './test-garden.ts';
import { cli, readToken, tendedBed } from './test-weeds.ts';

test("sync shares a tended close's bed as origin's branch tometo/beds/<class>", (t) => {
  const { dir, tip } = tendedBed(t, { 'checks/any-type.mjs': 'export {};\n' });
  const remote = bareRemote(dir);

  const synced = runGarden(dir, ['sync']);

  assert.deepEqual(
    [synced.status, synced.stderr, fixtureGit(remote, ['rev-parse', 'refs/heads/tometo/beds/any-type'])],
    [0, '', tip],
  );
});

test('sync in a repository with no origin prints that the garden stays local and that no events were shared', (t) => {
  const dir = planted(t);

  const result = runGarden(dir, ['sync']);

  assert.deepEqual(
    [result.status, Object.fromEntries(result.summary)],
    [0, { shared: 'local', events: 0 }],
    result.stderr,
  );
});

test('sync in a repository with no garden exits 2 saying to open it first', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });

  const result = runGarden(dir, ['sync']);

  assert.deepEqual(
    [result.status, /^garden: no garden in .*repo; run garden\.ts open first\n$/.test(result.stderr)],
    [2, true],
    result.stderr,
  );
});

test('sync to an origin it cannot reach exits 0 and prints offline with what git said', (t) => {
  const dir = planted(t);
  fixtureGit(dir, ['remote', 'add', 'origin', join(dirname(dir), 'missing.git')]);

  const result = runGarden(dir, ['sync']);

  assert.deepEqual(
    [result.status, result.summary.get('shared'), result.summary.get('events')],
    [0, 'offline', 0],
    result.stderr,
  );
  assert.match(
    String(result.summary.get('reason')),
    /^fatal: '.*missing\.git' does not appear to be a git repository$/,
  );
});

test('sync prints the files whose shared content it kept over the local one as conflicts', (t) => {
  const { first, second } = sharedPair(t);
  const path = 'events/0f/0f3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6.json';
  writeToLogByHand(first, path, '{"from":"first"}');
  writeToLogByHand(second, path, '{"from":"second"}');
  assert.equal(runGarden(first, ['sync']).status, 0);

  const result = runGarden(second, ['sync']);

  assert.deepEqual(
    [result.status, Object.fromEntries(result.summary)],
    [0, { shared: 'synced', events: 0, conflicts: [path] }],
    result.stderr,
  );
});

test('sync names each shared file it did not copy because it is not an event file, and still exits 0', (t) => {
  const { first, second } = sharedPair(t);
  writeToLogByHand(first, 'notes.txt', 'hello');
  assert.equal(runGarden(first, ['sync']).status, 0);

  const result = runGarden(second, ['sync']);

  assert.deepEqual([result.status, result.stderr], [0, 'garden: skipped notes.txt: not an event file\n']);
});

test('sync names a skipped shared file whose path breaks or reorders a line with those characters escaped', (t) => {
  const { first, second } = sharedPair(t);
  writeToLogByHand(first, 'a b‮.txt', 'hello');
  assert.equal(runGarden(first, ['sync']).status, 0);

  const result = runGarden(second, ['sync']);

  assert.equal(result.stderr, 'garden: skipped a\\u{2028}b\\u{202e}.txt: not an event file\n');
});

test('sync prints a reason whose text reorders a line with that character escaped', (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  remoteHook(remote, 'pre-receive', "printf 'closed \\342\\200\\256here\\n'\nexit 1");
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x']);

  const result = runGarden(dir, ['sync']);

  assert.deepEqual(
    [result.summary.get('shared'), result.summary.get('reason')],
    ['read-only', 'remote: closed \\u{202e}here'],
  );
});

test('sync takes no option, so --base, --class and --message are usage errors', (t) => {
  const dir = planted(t);

  const statuses = [
    runGarden(dir, ['sync', '--base', 'main']),
    runGarden(dir, ['sync', '--class', 'any-type']),
    runGarden(dir, ['sync', '--message', 'garden: watch']),
  ].map(({ status }) => status);

  assert.deepEqual(statuses, [2, 2, 2]);
});

test('sync --census records the census taken of that commit as the garden census', (t) => {
  const dir = planted(t);
  const { sha, pending } = pendCensus(dir);

  const result = runGarden(dir, ['sync', '--census', sha]);

  assert.deepEqual(
    [
      result.status,
      fixtureGit(dir, ['for-each-ref', '--format=%(objectname)', censusRef, 'refs/tometo-local/pending']),
    ],
    [0, pending],
  );
});

test('sync --census takes the commit id census.ts printed, and anything else is a usage error', (t) => {
  const dir = planted(t);

  const statuses = ['main', '../../heads/main', 'A'.repeat(40)].map(
    (census) => runGarden(dir, ['sync', '--census', census]).status,
  );

  assert.deepEqual(statuses, [2, 2, 2]);
});

test('commit is no longer a command: sync --census records the census', (t) => {
  const dir = planted(t);

  const result = runGarden(dir, ['commit', '--message', 'garden: watch abc1234']);

  assert.deepEqual([result.status, /^(usage: |garden: Unknown option '--message')/.test(result.stderr)], [2, true]);
});

test('sync --census --seeded adds a seed event naming the commit the seed pass read', (t) => {
  const dir = planted(t);
  const { sha } = pendCensus(dir);

  const result = runGarden(dir, ['sync', '--census', sha, '--seeded']);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    [...logFiles(dir).values()].map((event) => [event['op'], event['sha']]),
    [['seed', sha]],
  );
});

test('sync --census --seeded logs no seed while a seed line is neither queued nor declined, and names it', (t) => {
  const dir = planted(t);
  const { sha } = pendCensus(dir, { hits: { 'any-type': ['src/a.ts:1: const a: any = 1;'] } });

  const result = runGarden(dir, ['sync', '--census', sha, '--seeded']);

  assert.deepEqual(
    [result.status, result.stderr, logFiles(dir).size],
    [1, 'garden: seed line neither queued nor declined: = [any-type] src/a.ts 1\n', 0],
  );
});

test('sync --census --seeded counts a seed line queued when a weed of its class was added at its path', (t) => {
  const dir = planted(t);
  const { sha } = pendCensus(dir, {
    hits: { 'any-type': ['src/a.ts:1: const a: any = 1;', 'src/b.ts:1: const b: any = 2;'] },
  });
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:seed', '--census', sha]);
  cli(dir, ['add', '--class', 'ts-suppress', '--where', 'src/b.ts', '--source', 'commit:abc1234']);

  const result = runGarden(dir, ['sync', '--census', sha, '--seeded']);

  assert.deepEqual(
    [result.status, result.stderr],
    [1, 'garden: seed line neither queued nor declined: = [any-type] src/b.ts 1\n'],
  );
});

test('sync --census --seeded on a garden already seeded asks for nothing and logs no second seed', (t) => {
  const dir = planted(t);
  assert.equal(runGarden(dir, ['sync', '--census', pendCensus(dir).sha, '--seeded']).status, 0);
  commit(dir, { 'src/b.ts': 'export const b: any = 2;\n' });
  const { sha } = pendCensus(dir, { hits: { 'any-type': ['src/b.ts:1: export const b: any = 2;'] } });

  const result = runGarden(dir, ['sync', '--census', sha, '--seeded']);

  assert.deepEqual(
    [result.status, result.stderr, [...logFiles(dir).values()].filter((event) => event['op'] === 'seed').length],
    [0, '', 1],
  );
});

test('sync --census --seeded logs the seed once each path of each line is queued or declined', (t) => {
  const dir = planted(t);
  commit(dir, { 'src/b.ts': '// Loaded alone by the worker.\nexport function parse() {}\n' });
  const { sha } = pendCensus(dir, {
    hits: { 'any-type': ['src/a.ts:1: const a: any = 1;'] },
    duplicates: { parse: ['src/b.ts', 'src/c.ts'] },
  });
  cli(dir, [
    'decline',
    '--class',
    'duplicate-function',
    '--where',
    'src/b.ts',
    '--reason',
    'Loaded alone by the worker.',
    '--census',
    sha,
  ]);
  cli(dir, [
    'add',
    '--class',
    'duplicate-function',
    '--where',
    'src/c.ts:4',
    '--source',
    'census:seed',
    '--census',
    sha,
  ]);
  const read = readToken(dir, 'any-type', ['--census', sha]);
  cli(dir, [
    'decline',
    '--class',
    'any-type',
    '--where',
    'src/a.ts',
    '--reason',
    'a fixture',
    '--census',
    sha,
    '--read',
    read,
  ]);

  const result = runGarden(dir, ['sync', '--census', sha, '--seeded']);

  assert.deepEqual(
    [result.status, result.stderr, [...logFiles(dir).values()].some((event) => event['op'] === 'seed')],
    [0, '', true],
  );
});

test('sync --census --seeded with no census taken of that commit logs no seed and says why', (t) => {
  const dir = planted(t);
  const sha = fixtureGit(dir, ['rev-parse', 'HEAD']);

  const result = runGarden(dir, ['sync', '--census', sha, '--seeded']);

  assert.deepEqual(
    [result.status, result.stderr, logFiles(dir).size],
    [1, `garden: no census of ${sha} to record: run census.ts --rev ${sha} first\n`, 0],
  );
});

test('sync --census of a commit the garden census already covers records nothing and exits 0', (t) => {
  const dir = planted(t);
  const older = fixtureGit(dir, ['rev-parse', 'HEAD']);
  commit(dir, { 'src/b.ts': 'export const b = 2;\n' });
  assert.equal(runGarden(dir, ['sync', '--census', pendCensus(dir).sha]).status, 0);
  const recorded = fixtureGit(dir, ['rev-parse', censusRef]);

  const result = runGarden(dir, ['sync', '--census', older]);

  assert.deepEqual([result.status, result.stderr, fixtureGit(dir, ['rev-parse', censusRef])], [0, '', recorded]);
});
