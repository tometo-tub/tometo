import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { openClone } from './store-log.ts';
import { censusRef, parseCensus, pendingCensusRef, readCensusAt, writePendingCensus } from './store-census.ts';
import type { StoredCensus } from './store-census.ts';
import { sync } from './store-sync.ts';
import { commit, fixtureGit, startedCommands, startedGits } from './test-repo.ts';
import {
  anotherSyncMovesTheCensusFirst,
  bareRemote,
  censusText,
  planted,
  sharedPair,
  runGarden,
  writeCensusText,
} from './test-garden.ts';

const sharedCensusLeftOut = `the shared ${censusRef} on origin is not a census; it was left out, and the next census replaces it`;

function storedAt(dir: string, ref: string): StoredCensus {
  const read = readCensusAt(dir, ref);
  assert.ok(read.kind === 'census', `${ref} holds a census`);

  return read;
}

test('a pending census reads back byte for byte', (t) => {
  const dir = planted(t);
  const sha = fixtureGit(dir, ['rev-parse', 'HEAD']);
  const text = censusText(sha, { hits: { 'any-type': ['src/ä.ts:1: const ü: any = 1;'] } });

  writePendingCensus({ path: dir }, sha, text);

  assert.equal(storedAt(dir, pendingCensusRef(sha)).text, text);
});

test('a pending census is a commit named garden: census', (t) => {
  const dir = planted(t);
  const sha = fixtureGit(dir, ['rev-parse', 'HEAD']);

  writePendingCensus({ path: dir }, sha, censusText(sha));

  assert.equal(fixtureGit(dir, ['log', '-1', '--format=%s', pendingCensusRef(sha)]), 'garden: census');
});

test('a pending census written while another run holds its ref lock waits for the lock and lands', async (t) => {
  const dir = planted(t);
  const sha = fixtureGit(dir, ['rev-parse', 'HEAD']);
  const lock = join(dir, '.git', 'refs', 'tometo-local', 'pending', `${sha}.lock`);
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, '');
  const holder = spawn(
    process.execPath,
    [
      '-e',
      'console.log("held"); setTimeout(() => require("node:fs").rmSync(process.argv[1], { force: true }), 500);',
      lock,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  await new Promise((held) => holder.stdout.once('data', held));

  writePendingCensus({ path: dir }, sha, censusText(sha));

  assert.equal(storedAt(dir, pendingCensusRef(sha)).text, censusText(sha));
});

test('a pending census taken with extra patterns carries them as written', (t) => {
  const dir = planted(t);
  const sha = fixtureGit(dir, ['rev-parse', 'HEAD']);
  const patterns = '{ "patterns": [{ "id": "todo", "regex": "TODO" }] }\n';

  writePendingCensus({ path: dir }, sha, censusText(sha), patterns);

  assert.equal(storedAt(dir, pendingCensusRef(sha)).patterns, patterns);
});

test('a census ref whose census.json is not a census reads as not a census', (t) => {
  const dir = planted(t);
  const sha = fixtureGit(dir, ['rev-parse', 'HEAD']);

  writePendingCensus({ path: dir }, sha, '{"rev":"main"}\n');

  assert.equal(readCensusAt(dir, pendingCensusRef(sha)).kind, 'not a census');
});

test('a census ref whose census.json is not JSON reads as not a census', (t) => {
  const dir = planted(t);
  const sha = fixtureGit(dir, ['rev-parse', 'HEAD']);

  writePendingCensus({ path: dir }, sha, 'not json\n');

  assert.equal(readCensusAt(dir, pendingCensusRef(sha)).kind, 'not a census');
});

test('each malformed part of a census reads as not a census', () => {
  const good = {
    rev: 'main',
    sha: 'a'.repeat(40),
    takenAt: '2026-11-13T00:00:00.000Z',
    counts: { a: 1 },
    hits: { a: ['x.ts:1: a'] },
    duplicates: {},
  };
  const malformed: readonly Readonly<Record<string, unknown>>[] = [
    { counts: { a: 'many' } },
    { counts: { a: -1 } },
    { counts: { a: 1.5 } },
    { hits: { a: ['x.ts:1: a', 7] } },
    { hits: {} },
    { takenAt: 'yesterday' },
    { duplicates: 'none' },
  ];

  assert.notEqual(parseCensus(good), null);
  assert.deepEqual(
    malformed.map((part) => parseCensus({ ...good, ...part })),
    malformed.map(() => null),
  );
});

test('a census whose duplicate name or path holds a control character reads as not a census', () => {
  const census = (duplicates: Readonly<Record<string, readonly string[]>>): unknown => ({
    rev: 'main',
    sha: 'a'.repeat(40),
    takenAt: '2026-11-13T00:00:00.000Z',
    counts: {},
    hits: {},
    duplicates,
  });

  assert.deepEqual(
    [parseCensus(census({ 'format\u001b[2J': ['a.ts', 'b.ts'] })), parseCensus(census({ format: ['a.ts', 'b\n.ts'] }))],
    [null, null],
  );
});

test('a census whose duplicate names and paths are printable reads as a census that keeps them', () => {
  const census = parseCensus({
    rev: 'main',
    sha: 'a'.repeat(40),
    takenAt: '2026-11-13T00:00:00.000Z',
    counts: {},
    hits: {},
    duplicates: { format: ['a.ts', 'b.ts'] },
  });

  assert.deepEqual(census?.duplicates, { format: ['a.ts', 'b.ts'] });
});

test('a census whose sha is a revision expression rather than a commit id reads as not a census', (t) => {
  const dir = planted(t);
  const sha = fixtureGit(dir, ['rev-parse', 'HEAD']);

  writePendingCensus({ path: dir }, sha, censusText('origin/x$(touch${IFS}pwned)'));

  assert.equal(readCensusAt(dir, pendingCensusRef(sha)).kind, 'not a census');
});

function censusRefs(dir: string): string {
  return fixtureGit(dir, ['for-each-ref', '--format=%(refname) %(objectname)', censusRef, 'refs/tometo-local/pending']);
}

test('a sync of a garden with no origin records the pending census as its census', (t) => {
  const dir = planted(t);
  const sha = fixtureGit(dir, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: dir }, sha, censusText(sha));
  const pending = fixtureGit(dir, ['rev-parse', pendingCensusRef(sha)]);

  sync(openClone(dir), { attempts: 1, census: sha });

  assert.equal(censusRefs(dir), `${censusRef} ${pending}`);
});

test('a sync --census of a commit the repository holds no census of, pending or covering it, is refused, naming the census to take', (t) => {
  const dir = planted(t);
  const sha = fixtureGit(dir, ['rev-parse', 'HEAD']);

  const synced = runGarden(dir, ['sync', '--census', sha]);

  assert.deepEqual(
    [synced.status, synced.stderr],
    [1, `garden: no census of ${sha} to record: run census.ts --rev ${sha} first\n`],
  );
});

function record(place: string, sha: string): string {
  writePendingCensus({ path: place }, sha, censusText(sha));
  const pending = fixtureGit(place, ['rev-parse', pendingCensusRef(sha)]);
  sync(openClone(place), { attempts: 1, census: sha });

  return pending;
}

test('a sync keeps the census when the pending census is of an older base commit, and drops the pending one', (t) => {
  const place = planted(t);
  const older = fixtureGit(place, ['rev-parse', 'HEAD']);
  const kept = record(place, commit(place, { 'src/b.ts': 'export const b = 2;\n' }));

  record(place, older);

  assert.equal(censusRefs(place), `${censusRef} ${kept}`);
});

test('a sync --census of a newer base deletes the pending census of an older base a crashed tick left', (t) => {
  const place = planted(t);
  const older = fixtureGit(place, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: place }, older, censusText(older));

  const recorded = record(place, commit(place, { 'src/b.ts': 'export const b = 2;\n' }));

  assert.equal(censusRefs(place), `${censusRef} ${recorded}`);
});

test('a sync --census keeps a pending census of a base that descends from the census it records', (t) => {
  const place = planted(t);
  const older = fixtureGit(place, ['rev-parse', 'HEAD']);
  const newer = commit(place, { 'src/b.ts': 'export const b = 2;\n' });
  writePendingCensus({ path: place }, newer, censusText(newer));
  const pending = fixtureGit(place, ['rev-parse', pendingCensusRef(newer)]);

  const recorded = record(place, older);

  assert.equal(censusRefs(place), `${pendingCensusRef(newer)} ${pending}\n${censusRef} ${recorded}`);
});

test('a sync --census keeps a pending census of a commit the checkout lacks', (t) => {
  const place = planted(t);
  const missing = 'f'.repeat(40);
  writePendingCensus({ path: place }, missing, censusText(missing));
  const pending = fixtureGit(place, ['rev-parse', pendingCensusRef(missing)]);

  const recorded = record(place, fixtureGit(place, ['rev-parse', 'HEAD']));

  assert.equal(censusRefs(place), `${pendingCensusRef(missing)} ${pending}\n${censusRef} ${recorded}`);
});

test('a sync --census of a commit the checkout lacks records the census and drops the pending one', (t) => {
  const place = planted(t);

  const recorded = record(place, 'f'.repeat(40));

  assert.equal(censusRefs(place), `${censusRef} ${recorded}`);
});

test('a sync --census that finds no pending census to drop starts no git to delete one', (t) => {
  const place = planted(t);
  const sha = fixtureGit(place, ['rev-parse', 'HEAD']);
  record(place, sha);
  const started = startedCommands(t);

  sync(openClone(place), { attempts: 1, census: sha });

  assert.deepEqual([started.includes('for-each-ref'), started.includes('update-ref')], [true, false]);
});

test('a sync whose log the origin already holds still pushes the census it records', (t) => {
  const place = planted(t);
  const remote = bareRemote(place);
  assert.equal(sync(openClone(place), { attempts: 1 }).state, 'synced');

  const recorded = record(place, fixtureGit(place, ['rev-parse', 'HEAD']));

  assert.equal(fixtureGit(remote, ['for-each-ref', '--format=%(objectname)', censusRef]), recorded);
});

test('a sync asks a git that only reads for the first branch fetched from origin that holds its census commit', (t) => {
  const place = planted(t);
  bareRemote(place);
  const sha = fixtureGit(place, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: place }, sha, censusText(sha));
  const started = startedGits(t);

  sync(openClone(place), { attempts: 1, census: sha });

  assert.deepEqual(
    started()
      .map(({ args }) => args)
      .filter((args) => args.includes('refs/remotes/origin/')),
    [['for-each-ref', '--count=1', '--format=%(refname)', `--contains=${sha}`, 'refs/remotes/origin/']],
  );
});

// A base commit pushed to origin, as a census is shared only of a commit a branch fetched from origin holds.
function onOrigin(place: string, sha: string): string {
  fixtureGit(place, ['push', '-q', 'origin', `${sha}:refs/heads/base-${sha.slice(0, 8)}`]);

  return sha;
}

function remoteCensus(remote: string): string {
  return fixtureGit(remote, ['for-each-ref', '--format=%(objectname)', censusRef]);
}

test('a census of a newer base commit replaces the shared census on the origin', (t) => {
  const { first, second, remote } = sharedPair(t);
  record(first, fixtureGit(first, ['rev-parse', 'HEAD']));

  const newer = record(second, onOrigin(second, commit(second, { 'src/b.ts': 'export const b = 2;\n' })));

  assert.equal(remoteCensus(remote), newer);
});

test('a census deleted on the origin is pushed back by the next sync', (t) => {
  const place = planted(t);
  const remote = bareRemote(place);
  const recorded = record(place, fixtureGit(place, ['rev-parse', 'HEAD']));
  fixtureGit(remote, ['update-ref', '-d', censusRef]);

  sync(openClone(place), { attempts: 1 });

  assert.equal(remoteCensus(remote), recorded);
});

test('a repository with no census takes the shared census as its own', (t) => {
  const { first, second } = sharedPair(t);
  const shared = record(first, fixtureGit(first, ['rev-parse', 'HEAD']));

  sync(openClone(second), { attempts: 1 });

  assert.equal(censusRefs(second), `${censusRef} ${shared}`);
});

test('a sync that takes the shared census as its own does not say it left it out', (t) => {
  const { first, second } = sharedPair(t);
  record(first, fixtureGit(first, ['rev-parse', 'HEAD']));

  assert.equal(sync(openClone(second), { attempts: 1 }).notes.includes(sharedCensusLeftOut), false);
});

test('a repository takes a shared census of a newer base commit in place of its own, and leaves it on the origin', (t) => {
  const { first, second, remote } = sharedPair(t);
  record(first, fixtureGit(first, ['rev-parse', 'HEAD']));
  sync(openClone(second), { attempts: 1 });
  const newer = record(first, onOrigin(first, commit(first, { 'src/b.ts': 'export const b = 2;\n' })));

  sync(openClone(second), { attempts: 1 });

  assert.deepEqual([censusRefs(second), remoteCensus(remote)], [`${censusRef} ${newer}`, newer]);
});

function newerCensusRecordedWhileLocal(t: TestContext): {
  readonly place: string;
  readonly remote: string;
  readonly newer: string;
} {
  const place = planted(t);
  const remote = bareRemote(place);
  record(place, fixtureGit(place, ['rev-parse', 'HEAD']));
  fixtureGit(place, ['config', 'tometo.share', 'false']);
  const newer = record(place, onOrigin(place, commit(place, { 'src/b.ts': 'export const b = 2;\n' })));
  fixtureGit(place, ['config', 'tometo.share', 'true']);

  return { place, remote, newer };
}

test('a census of a newer base commit recorded while the garden was local is kept over the shared one, and pushed', (t) => {
  const { place, remote, newer } = newerCensusRecordedWhileLocal(t);

  sync(openClone(place), { attempts: 1 });

  assert.deepEqual([censusRefs(place), remoteCensus(remote)], [`${censusRef} ${newer}`, newer]);
});

test('a sync that keeps its census of a newer base commit over the shared one does not say it left the shared one out', (t) => {
  const { place } = newerCensusRecordedWhileLocal(t);

  assert.equal(sync(openClone(place), { attempts: 1 }).notes.includes(sharedCensusLeftOut), false);
});

function pushNotACensus(place: string, remote: string): string {
  const sha = fixtureGit(place, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: place }, sha, '{"rev":"main"}\n');
  fixtureGit(place, ['push', '-q', remote, `+${pendingCensusRef(sha)}:${censusRef}`]);
  fixtureGit(place, ['update-ref', '-d', pendingCensusRef(sha)]);

  return remoteCensus(remote);
}

test('a shared census that is not a census is not taken in place of the local one', (t) => {
  const place = planted(t);
  const remote = bareRemote(place);
  const recorded = record(place, fixtureGit(place, ['rev-parse', 'HEAD']));
  pushNotACensus(place, remote);

  sync(openClone(place), { attempts: 1 });

  assert.equal(censusRefs(place), `${censusRef} ${recorded}`);
});

test('a sync says when it left out a shared census that is not a census', (t) => {
  const place = planted(t);
  pushNotACensus(place, bareRemote(place));

  assert.equal(sync(openClone(place), { attempts: 1 }).notes.includes(sharedCensusLeftOut), true);
});

test('a sync whose origin cannot be reached records the pending census as its census', (t) => {
  const place = planted(t);
  fixtureGit(place, ['remote', 'add', 'origin', join(dirname(place), 'no-such-remote.git')]);

  const pending = record(place, fixtureGit(place, ['rev-parse', 'HEAD']));

  assert.equal(censusRefs(place), `${censusRef} ${pending}`);
});

function eachHolds(places: readonly string[], remote: string): readonly string[] {
  places.forEach((place) => sync(openClone(place), { attempts: 1 }));

  return [...places.map((place) => censusRefs(place)), `${censusRef} ${remoteCensus(remote)}`];
}

test('two clones that take censuses of the same base commit both end with the first one shared', (t) => {
  const { first, second, remote } = sharedPair(t);
  const base = fixtureGit(first, ['rev-parse', 'HEAD']);
  const shared = record(first, base);

  record(second, base);

  assert.deepEqual(eachHolds([first, second], remote), Array(3).fill(`${censusRef} ${shared}`));
});

test('a clone that recorded a census while local takes the shared census of the same base commit in its place', (t) => {
  const { first, second, remote } = sharedPair(t);
  const base = fixtureGit(first, ['rev-parse', 'HEAD']);
  fixtureGit(second, ['config', 'tometo.share', 'false']);
  writePendingCensus({ path: second }, base, censusText(base, { rev: 'HEAD' }));
  sync(openClone(second), { attempts: 1, census: base });
  fixtureGit(second, ['config', 'tometo.share', 'true']);
  const shared = record(first, base);

  assert.deepEqual(eachHolds([second], remote), Array(2).fill(`${censusRef} ${shared}`));
});

test('a clone that takes a census of an ancestor of the shared census base keeps the shared census', (t) => {
  const { first, second, remote } = sharedPair(t);
  const older = fixtureGit(first, ['rev-parse', 'HEAD']);
  const shared = record(first, onOrigin(first, commit(first, { 'src/b.ts': 'export const b = 2;\n' })));
  fixtureGit(second, ['fetch', '-q', first, 'main']);

  record(second, older);

  assert.deepEqual(eachHolds([first, second], remote), Array(3).fill(`${censusRef} ${shared}`));
});

test('a clone that takes a census of a descendant of the shared census base replaces it on both', (t) => {
  const { first, second, remote } = sharedPair(t);
  record(first, fixtureGit(first, ['rev-parse', 'HEAD']));

  const newer = record(second, onOrigin(second, commit(second, { 'src/b.ts': 'export const b = 2;\n' })));

  assert.deepEqual(eachHolds([first, second], remote), Array(3).fill(`${censusRef} ${newer}`));
});

test('a clone that takes a census of a rewritten base replaces the shared census on both', (t) => {
  const { first, second, remote } = sharedPair(t);
  record(first, fixtureGit(first, ['rev-parse', 'HEAD']));

  const rewritten = record(second, onOrigin(second, rewrittenBase(second)));

  assert.deepEqual(eachHolds([first, second], remote), Array(3).fill(`${censusRef} ${rewritten}`));
});

test('a clone whose checkout lacks the shared census base commit records its own census over it', (t) => {
  const { first, second, remote } = sharedPair(t);
  record(first, commit(first, { 'src/b.ts': 'export const b = 2;\n' }));

  const own = record(second, fixtureGit(second, ['rev-parse', 'HEAD']));

  assert.deepEqual(eachHolds([second], remote), Array(2).fill(`${censusRef} ${own}`));
});

function rewrittenBase(dir: string): string {
  fixtureGit(dir, ['switch', '-q', '--orphan', 'rewritten']);

  return commit(dir, { 'src/a.ts': 'export const a = 3;\n' });
}

test('a census push whose lease another clone took first is decided again against the census fetched next', (t) => {
  const { first, second, remote } = sharedPair(t);
  const staleMirror = join(dirname(second), 'mirror.git');
  fixtureGit(dirname(second), ['init', '-q', '--bare', staleMirror]);
  fixtureGit(second, ['remote', 'set-url', 'origin', staleMirror]);
  fixtureGit(second, ['remote', 'set-url', '--push', 'origin', remote]);
  record(first, fixtureGit(first, ['rev-parse', 'HEAD']));
  const sha = onOrigin(second, rewrittenBase(second));
  writePendingCensus({ path: second }, sha, censusText(sha));
  const pending = fixtureGit(second, ['rev-parse', pendingCensusRef(sha)]);
  const waits: number[] = [];

  const result = sync(openClone(second), {
    attempts: 2,
    census: sha,
    wait: (ms) => {
      waits.push(ms);
      fixtureGit(remote, ['push', '-q', staleMirror, 'refs/tometo/*:refs/tometo/*']);
    },
  });

  assert.deepEqual(
    [result.state, waits.length, remoteCensus(remote), censusRefs(second)],
    ['synced', 1, pending, `${censusRef} ${pending}`],
  );
});

test('a sync whose move to the shared census another sync in this repository beat with another census ends behind, saying so', (t) => {
  const { first, second } = sharedPair(t);
  record(first, fixtureGit(first, ['rev-parse', 'HEAD']));
  const sha = commit(second, { 'src/b.ts': 'export const b = 2;\n' });
  writePendingCensus({ path: second }, sha, censusText(sha));
  anotherSyncMovesTheCensusFirst(t, second, fixtureGit(second, ['rev-parse', pendingCensusRef(sha)]));

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual([result.state, result.reason], ['behind', 'another sync in this repository moved the census first']);
});

test('a sync whose record of its pending census another sync in this repository beat with another census ends behind', (t) => {
  const place = planted(t);
  bareRemote(place);
  const sha = fixtureGit(place, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: place }, sha, censusText(sha));
  const other = commit(place, { 'src/b.ts': 'export const b = 2;\n' });
  writePendingCensus({ path: place }, other, censusText(other));
  anotherSyncMovesTheCensusFirst(t, place, fixtureGit(place, ['rev-parse', pendingCensusRef(other)]));

  assert.equal(sync(openClone(place), { attempts: 1, census: sha }).state, 'behind');
});

test('a sync --census whose last record another sync in this repository beat keeps the pending census', (t) => {
  const place = planted(t);
  const sha = fixtureGit(place, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: place }, sha, censusText(sha));
  const pending = fixtureGit(place, ['rev-parse', pendingCensusRef(sha)]);
  const other = commit(place, { 'src/b.ts': 'export const b = 2;\n' });
  writePendingCensus({ path: place }, other, censusText(other));
  const theirs = fixtureGit(place, ['rev-parse', pendingCensusRef(other)]);
  anotherSyncMovesTheCensusFirst(t, place, theirs);

  sync(openClone(place), { attempts: 1, census: sha });

  assert.deepEqual(
    [
      fixtureGit(place, ['rev-parse', censusRef]),
      fixtureGit(place, ['for-each-ref', '--format=%(objectname)', pendingCensusRef(sha)]),
    ],
    [theirs, pending],
  );
});

test('a sync --census whose last record another sync in this repository beat says the census stays pending', (t) => {
  const place = planted(t);
  const sha = fixtureGit(place, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: place }, sha, censusText(sha));
  const other = commit(place, { 'src/b.ts': 'export const b = 2;\n' });
  writePendingCensus({ path: place }, other, censusText(other));
  anotherSyncMovesTheCensusFirst(t, place, fixtureGit(place, ['rev-parse', pendingCensusRef(other)]));

  const synced = runGarden(place, ['sync', '--census', sha]);

  assert.deepEqual(
    [synced.status, synced.stderr],
    [0, `garden: another sync moved the census first; the census of ${sha} stays pending for the next sync\n`],
  );
});

test('a sync --census whose census another sync in this repository recorded first counts it recorded', (t) => {
  const place = planted(t);
  const sha = fixtureGit(place, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: place }, sha, censusText(sha));
  const pending = fixtureGit(place, ['rev-parse', pendingCensusRef(sha)]);
  anotherSyncMovesTheCensusFirst(t, place, pending);

  const synced = runGarden(place, ['sync', '--census', sha]);

  assert.deepEqual(
    [
      synced.stderr,
      fixtureGit(place, ['for-each-ref', '--format=%(refname) %(objectname)', censusRef, 'refs/tometo-local/pending']),
    ],
    ['', `${censusRef} ${pending}`],
  );
});

test('a census move that fails while the census is as it was stops the sync with what git said', (t) => {
  const place = planted(t);
  const sha = fixtureGit(place, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: place }, sha, censusText(sha));
  mkdirSync(join(place, '.git', 'refs', 'tometo'), { recursive: true });
  writeFileSync(join(place, '.git', 'refs', 'tometo', 'census.lock'), '');

  assert.throws(() => sync(openClone(place), { attempts: 1, census: sha }), /cannot lock ref 'refs\/tometo\/census'/);
});

test('a census of a commit no branch fetched from origin holds stays local, and the sync says so on stderr', (t) => {
  const place = planted(t);
  const remote = bareRemote(place);
  const sha = commit(place, { 'src/b.ts': 'export const b = 2;\n' });
  writePendingCensus({ path: place }, sha, censusText(sha));
  const pending = fixtureGit(place, ['rev-parse', pendingCensusRef(sha)]);

  const synced = runGarden(place, ['sync', '--census', sha]);

  assert.deepEqual(
    [synced.status, synced.stderr, remoteCensus(remote), fixtureGit(place, ['rev-parse', censusRef])],
    [0, `garden: the census of ${sha} stays local: no branch fetched from origin holds that commit\n`, '', pending],
  );
});

function writeUnreadableCensus(place: string): void {
  const sha = fixtureGit(place, ['rev-parse', 'HEAD']);
  writeCensusText(
    place,
    JSON.stringify({ rev: 'main', sha, takenAt: '', counts: { 'any-type': 1 }, hits: {}, duplicates: {} }),
  );
}

test('a repository census that is not a census stays local and is never pushed to an origin without one', (t) => {
  const place = planted(t);
  const remote = bareRemote(place);
  writeUnreadableCensus(place);

  sync(openClone(place), { attempts: 1 });

  assert.equal(remoteCensus(remote), '');
});

test('a sync of a repository whose census is not a census says on stderr that it stays local, and how to replace it', (t) => {
  const place = planted(t);
  bareRemote(place);
  writeUnreadableCensus(place);

  const synced = runGarden(place, ['sync']);

  assert.deepEqual(
    [synced.status, synced.stderr],
    [
      0,
      `garden: the garden's ${censusRef} is not a census, so it stays local; delete it (git update-ref -d ${censusRef}), and the next tick records a new one\n`,
    ],
  );
});

test('a sync of a repository whose census, not a census, is the one the origin holds does not say it left the shared one out', (t) => {
  const place = planted(t);
  const remote = bareRemote(place);
  writeUnreadableCensus(place);
  fixtureGit(place, ['push', '-q', remote, `${censusRef}:${censusRef}`]);

  assert.equal(sync(openClone(place), { attempts: 1 }).notes.includes(sharedCensusLeftOut), false);
});

test('a census of a commit only a tag and another remote hold stays local', (t) => {
  const place = planted(t);
  const remote = bareRemote(place);
  const upstream = join(dirname(place), 'upstream.git');
  fixtureGit(place, ['init', '-q', '--bare', upstream]);
  fixtureGit(place, ['remote', 'add', 'upstream', upstream]);
  const sha = commit(place, { 'src/b.ts': 'export const b = 2;\n' });
  fixtureGit(place, ['tag', 'private']);
  fixtureGit(place, ['push', '-q', 'upstream', 'main']);
  fixtureGit(place, ['reset', '-q', '--hard', 'HEAD~1']);
  writePendingCensus({ path: place }, sha, censusText(sha));

  const synced = runGarden(place, ['sync', '--census', sha]);

  assert.deepEqual(
    [synced.status, synced.stderr, remoteCensus(remote), fixtureGit(upstream, ['rev-parse', 'main'])],
    [0, `garden: the census of ${sha} stays local: no branch fetched from origin holds that commit\n`, '', sha],
  );
});

test('a census of a commit the checkout lacks stays local', (t) => {
  const place = planted(t);
  const remote = bareRemote(place);
  const missing = 'f'.repeat(40);
  writePendingCensus({ path: place }, missing, censusText(missing));

  const result = sync(openClone(place), { attempts: 1, census: missing });

  assert.deepEqual(
    [
      result.notes.includes(`the census of ${missing} stays local: no branch fetched from origin holds that commit`),
      remoteCensus(remote),
    ],
    [true, ''],
  );
});

test('a census commit is authored as tometo with no address, and an origin that checks every object takes it', (t) => {
  const place = planted(t);
  const remote = bareRemote(place);
  fixtureGit(remote, ['config', 'receive.fsckObjects', 'true']);
  const sha = fixtureGit(place, ['rev-parse', 'HEAD']);

  const pending = record(place, sha);

  assert.deepEqual(
    [fixtureGit(place, ['log', '-1', '--format=%an <%ae>|%cn <%ce>', pending]), remoteCensus(remote)],
    ['tometo <>|tometo <>', pending],
  );
});
