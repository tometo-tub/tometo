// Run: node --test store-claims.test.ts
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { claimLifetimeMs } from './log.ts';
import { append, openRepository } from './store-log.ts';
import { sync } from './store-sync.ts';
import { logFiles } from './test-log.ts';
import { git, now, scriptProcess } from './test-repo.ts';
import { gitignoreNote, planted, sharedPair, runGarden } from './test-garden.ts';
import { addWeed, cli, cliWith as claimWith, script } from './test-weeds.ts';

function liveClaimWriters(gitDir: string, reader = now): readonly unknown[] {
  const events = [...logFiles(gitDir).values()];
  const released = new Set(events.filter((event) => event['op'] === 'release').map((event) => event['claim']));

  return events
    .filter((event) => event['op'] === 'claim' && !released.has(event['uuid']))
    .filter((event) => typeof event['until'] === 'string' && Date.parse(event['until']) > reader.getTime())
    .map((event) => event['writer']);
}

function writerOf(dir: string): string {
  return openRepository(dir).writer;
}

function holderOf(dir: string): string {
  return `writer ${writerOf(dir).slice(0, 8)}`;
}

function racedPair(t: TestContext) {
  const pair = sharedPair(t);
  const { first, second, remote } = pair;
  addWeed(first, 'src/a.ts:1');
  sync(openRepository(first), { attempts: 1 });
  sync(openRepository(second), { attempts: 1 });
  const staleMirror = join(dirname(second), 'mirror.git');
  git(dirname(second), ['init', '-q', '--bare', staleMirror]);
  git(remote, ['push', '-q', staleMirror, 'refs/tometo/*:refs/tometo/*']);
  git(second, ['remote', 'set-url', 'origin', staleMirror]);
  git(second, ['remote', 'set-url', '--push', 'origin', remote]);
  const catchUp = (): void => {
    git(remote, ['push', '-q', '--force', staleMirror, 'refs/tometo/*:refs/tometo/*']);
  };

  return { ...pair, catchUp };
}

function racedTrio(t: TestContext) {
  const raced = racedPair(t);
  const third = planted(t);
  git(third, ['remote', 'add', 'origin', raced.remote]);

  return { ...raced, third };
}

async function claimProcess(cwd: string): Promise<string> {
  return (await scriptProcess(script, cwd, ['claim', '--class', 'any-type'])).stdout;
}

test('two claim processes started together against one origin: one prints claimed, the other taken, in each of 5 rounds', async (t) => {
  const rounds: (readonly unknown[])[] = [];

  for (let round = 0; round < 5; round += 1) {
    const { first, second, remote } = sharedPair(t);
    addWeed(first, 'src/a.ts:1');
    sync(openRepository(first), { attempts: 1 });

    const said = await Promise.all([claimProcess(first), claimProcess(second)]);

    rounds.push([said.map((line) => line.split(' ')[0]).sort(), liveClaimWriters(remote, new Date()).length]);
  }

  assert.deepEqual(
    rounds,
    Array.from({ length: 5 }, () => [['claimed', 'taken'], 1]),
  );
});

test('a claim whose push loses to another writer that claimed first, on the merge path, yields and prints taken', (t) => {
  const { first, second, remote, catchUp } = racedPair(t);
  assert.equal(cli(first, ['claim', '--class', 'any-type'], process.env, now).status, 0);
  addWeed(second, 'src/b.ts:1');

  const claimed = claimWith(second, ['claim', '--class', 'any-type'], { wait: catchUp });

  assert.deepEqual(
    [claimed.status, claimed.stdout, liveClaimWriters(remote)],
    [1, `taken any-type by ${holderOf(first)} until 2026-11-07T18:00:00.000Z\n`, [writerOf(first)]],
  );
});

test('a claim that yields on its first attempt and lands on a later one prints taken, from the replay', (t) => {
  const { first, second, third, remote, catchUp } = racedTrio(t);
  assert.equal(cli(first, ['claim', '--class', 'any-type'], process.env, now).status, 0);
  const waits: number[] = [];

  const claimed = claimWith(second, ['claim', '--class', 'any-type'], {
    wait: (ms) => {
      waits.push(ms);
      catchUp();

      if (waits.length === 1) {
        addWeed(third, 'src/third.ts:1');
        sync(openRepository(third), { attempts: 1 });
      }
    },
  });

  assert.deepEqual(
    [claimed.status, claimed.stdout, waits.length, liveClaimWriters(remote)],
    [1, `taken any-type by ${holderOf(first)} until 2026-11-07T18:00:00.000Z\n`, 2, [writerOf(first)]],
  );
});

function crashedClaim(dir: string, at: Date): void {
  const crashed = openRepository(dir);
  const until = new Date(at.getTime() + claimLifetimeMs).toISOString();
  append(
    crashed,
    () => ({ drafts: [{ op: 'claim', class: 'any-type', writer: crashed.writer, holder: 'crashed', until }] }),
    at,
  );
}

test('a claim appended and never pushed is given back by the next open once another writer claimed the class', (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openRepository(first), { attempts: 1 });
  sync(openRepository(second), { attempts: 1 });
  crashedClaim(second, new Date());
  assert.equal(cli(first, ['claim', '--class', 'any-type']).status, 0);

  const opened = runGarden(second, ['open', '--base', 'main']);

  assert.deepEqual(
    [opened.status, opened.stderr, liveClaimWriters(remote, new Date())],
    [0, `${gitignoreNote}garden: gave back the claim of any-type; ${holderOf(first)} holds it\n`, [writerOf(first)]],
  );
});

test('a sync that gives back a claim counts the claim and its release as pushed', (t) => {
  const { first, second } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openRepository(first), { attempts: 1 });
  sync(openRepository(second), { attempts: 1 });
  crashedClaim(second, new Date());
  assert.equal(cli(first, ['claim', '--class', 'any-type']).status, 0);

  const result = sync(openRepository(second), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.notes, result.pushedEvents],
    ['synced', [`gave back the claim of any-type; ${holderOf(first)} holds it`], 2],
  );
});

test('a claim appended and never pushed of a class nobody else claimed is pushed by the next open', (t) => {
  const { first, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  crashedClaim(first, new Date());

  const opened = runGarden(first, ['open', '--base', 'main']);

  assert.deepEqual(
    [opened.status, opened.stderr, liveClaimWriters(remote, new Date())],
    [0, gitignoreNote, [writerOf(first)]],
  );
});

function twoReadyClasses(dir: string): void {
  ['src/a.ts:1', 'src/b.ts:1', 'src/c.ts:1'].forEach((where) => {
    addWeed(dir, where);
  });
  ['src/d.ts:1', 'src/e.ts:1'].forEach((where) => {
    addWeed(dir, where, 'other');
  });
}

test('claim with no class, losing the first ready class to another writer in a race, claims the next ready one', (t) => {
  const { first, second, catchUp } = racedPair(t);
  twoReadyClasses(first);
  sync(openRepository(first), { attempts: 1 });
  catchUp();
  sync(openRepository(second), { attempts: 1 });
  assert.equal(cli(first, ['claim', '--class', 'any-type'], process.env, now).status, 0);

  const claimed = claimWith(second, ['claim'], { wait: catchUp });

  assert.deepEqual([claimed.status, claimed.stdout], [0, 'claimed other until 2026-11-07T18:00:00.000Z\n']);
});

test("claim with no class whose first sync fetches another writer's claim of the first ready class claims the next one", (t) => {
  const { first, second } = sharedPair(t);
  twoReadyClasses(first);
  sync(openRepository(first), { attempts: 1 });
  sync(openRepository(second), { attempts: 1 });
  assert.equal(cli(first, ['claim'], process.env, now).stdout, 'claimed any-type until 2026-11-07T18:00:00.000Z\n');

  const claimed = cli(second, ['claim'], process.env, now);

  assert.deepEqual([claimed.status, claimed.stdout], [0, 'claimed other until 2026-11-07T18:00:00.000Z\n']);
});

test('a claim whose until has passed lets another writer claim the class', (t) => {
  const { first, second } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openRepository(first), { attempts: 1 });
  assert.equal(cli(first, ['claim', '--class', 'any-type'], process.env, now).status, 0);
  const afterUntil = new Date(now.getTime() + claimLifetimeMs);

  const claimed = cli(second, ['claim', '--class', 'any-type'], process.env, afterUntil);

  assert.deepEqual([claimed.status, claimed.stdout], [0, 'claimed any-type until 2026-11-08T00:00:00.000Z\n']);
});

test('release --class by the holder pushes the release, says so, and another repository can then claim the class', (t) => {
  const { first, second } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openRepository(first), { attempts: 1 });
  assert.equal(cli(first, ['claim', '--class', 'any-type'], process.env, now).status, 0);

  const released = cli(first, ['release', '--class', 'any-type'], process.env, now);
  const claimed = cli(second, ['claim', '--class', 'any-type'], process.env, now);

  assert.deepEqual(
    [released.status, released.stdout, claimed.stdout],
    [0, 'released any-type; synced\n', 'claimed any-type until 2026-11-07T18:00:00.000Z\n'],
  );
});
