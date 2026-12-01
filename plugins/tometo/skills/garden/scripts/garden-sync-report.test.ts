import assert from 'node:assert/strict';
import { test } from 'node:test';
import { censusRef, pendingCensusRef, writePendingCensus } from './store-census.ts';
import { commit, git } from './test-repo.ts';
import {
  anotherSyncMovesTheCensusFirst,
  bareRemote,
  censusText,
  gitignoreNote,
  planted,
  sharedPair,
  runGarden,
  writeCensusText,
} from './test-garden.ts';
import { addWeed, cli, tendedBed } from './test-weeds.ts';

test('sync --census says the census stays local when no branch fetched from origin holds its commit', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  const sha = commit(dir, { 'src/b.ts': 'export const b = 2;\n' });
  writePendingCensus({ path: dir }, sha, censusText(sha));

  const synced = runGarden(dir, ['sync', '--census', sha]);

  assert.deepEqual(
    [synced.status, synced.stderr],
    [0, `garden: the census of ${sha} stays local: no branch fetched from origin holds that commit\n`],
  );
});

test('sync says a repository census that is not a census stays local, and how to replace it', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  writeCensusText(dir, '{"rev":"main"}\n');

  const synced = runGarden(dir, ['sync']);

  assert.deepEqual(
    [synced.status, synced.stderr],
    [
      0,
      `garden: the garden's ${censusRef} is not a census, so it stays local; delete it (git update-ref -d ${censusRef}), and the next tick records a new one\n`,
    ],
  );
});

test('sync --census says the census stays pending when another sync in this repository moved the census first', (t) => {
  const dir = planted(t);
  const sha = git(dir, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: dir }, sha, censusText(sha));
  const other = commit(dir, { 'src/b.ts': 'export const b = 2;\n' });
  writePendingCensus({ path: dir }, other, censusText(other));
  anotherSyncMovesTheCensusFirst(t, dir, git(dir, ['rev-parse', pendingCensusRef(other)]));

  const synced = runGarden(dir, ['sync', '--census', sha]);

  assert.deepEqual(
    [synced.status, synced.stderr],
    [0, `garden: another sync moved the census first; the census of ${sha} stays pending for the next sync\n`],
  );
});

function claimAnyType(dir: string): void {
  addWeed(dir, 'src/a.ts:1');
  const claimed = cli(dir, ['claim', '--class', 'any-type']);
  assert.equal(claimed.status, 0, claimed.stderr);
}

test('open says which claim its sync gave back, and who holds the class', (t) => {
  const { first, second } = sharedPair(t);
  git(second, ['config', 'tometo.share', 'false']);
  claimAnyType(second);
  git(second, ['config', 'tometo.share', 'true']);
  claimAnyType(first);
  const holder = `writer ${git(first, ['config', 'tometo.writer']).slice(0, 8)}`;

  const opened = runGarden(second, ['open', '--base', 'main']);

  assert.deepEqual(
    [opened.status, opened.stderr],
    [0, `${gitignoreNote}garden: gave back the claim of any-type; ${holder} holds it\n`],
  );
});

test("sync names a bed it left out because the bed does not descend from origin's bed", (t) => {
  const { dir } = tendedBed(t, { 'checks/any-type.mjs': 'export {};\n' });
  const remote = bareRemote(dir);
  // The base moved on after the bed was made, so the bed does not descend from it.
  git(dir, ['push', '-q', remote, 'main:refs/tometo/beds/any-type']);

  const synced = runGarden(dir, ['sync']);

  assert.deepEqual(
    [synced.status, synced.stderr],
    [0, "garden: any-type: tometo/any-type does not descend from origin's bed\n"],
  );
});
