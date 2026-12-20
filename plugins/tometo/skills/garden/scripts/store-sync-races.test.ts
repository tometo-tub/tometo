import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { eventPath } from './log.ts';
import { logRef, openClone } from './store-log.ts';
import { censusRef, writePendingCensus } from './store-census.ts';
import { lostRaceOf, mergeShared, sleep, sync } from './store-sync.ts';
import { writeToLogByHand } from './test-log.ts';
import { fixtureGit, scriptProcess } from './test-repo.ts';
import { serve, silentPushAllowedMs, silentServer } from './test-serve.ts';
import {
  anotherSyncMovesTheCensusFirst,
  bareRemote,
  censusText,
  planted,
  remoteHook,
  sharedPair,
  gardenScript,
  writeCensus,
} from './test-garden.ts';
import { addWeed, wheres } from './test-weeds.ts';

test('a push the origin rejects as not a fast-forward waits, fetches again, and lands on the next attempt', (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  const staleMirror = join(dirname(second), 'mirror.git');
  fixtureGit(dirname(second), ['init', '-q', '--bare', staleMirror]);
  fixtureGit(second, ['remote', 'set-url', 'origin', staleMirror]);
  fixtureGit(second, ['remote', 'set-url', '--push', 'origin', remote]);
  addWeed(second, 'src/b.ts:1');
  const waits: number[] = [];

  const result = sync(openClone(second), {
    attempts: 2,
    wait: (ms) => {
      waits.push(ms);
      fixtureGit(remote, ['push', '-q', staleMirror, `${logRef}:${logRef}`]);
    },
  });

  assert.deepEqual(
    [result.state, waits.length, wheres(second), fixtureGit(remote, ['rev-parse', logRef])],
    ['synced', 1, ['src/a.ts:1', 'src/b.ts:1'], fixtureGit(second, ['rev-parse', logRef])],
  );
});

// The quarantine variable is unset so git lets the hook move a ref.
function moveWhileMarked(remote: string, marker: string, once: boolean): void {
  remoteHook(
    remote,
    'pre-receive',
    [
      'unset GIT_QUARANTINE_PATH',
      `if [ -f ${marker} ]; then`,
      ...(once ? [`  rm ${marker}`] : []),
      '  t=$(git rev-parse refs/tometo/log)',
      '  export GIT_AUTHOR_NAME=x GIT_AUTHOR_EMAIL=x@example.com GIT_COMMITTER_NAME=x GIT_COMMITTER_EMAIL=x@example.com',
      '  git update-ref refs/tometo/log "$(git commit-tree "$t^{tree}" -p "$t" -m moved)"',
      'fi',
    ].join('\n'),
  );
  writeFileSync(join(remote, marker), '');
}

test('a push the origin refuses because another push moved the log first is tried again, and lands', (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  addWeed(dir, 'src/a.ts:1');
  sync(openClone(dir), { attempts: 1 });
  moveWhileMarked(remote, 'moving', true);
  addWeed(dir, 'src/b.ts:1');

  const result = sync(openClone(dir), { attempts: 2, wait: () => undefined });

  assert.deepEqual(
    [result.state, fixtureGit(remote, ['rev-parse', logRef])],
    ['synced', fixtureGit(dir, ['rev-parse', logRef])],
  );
});

test("a push lost to another push ends behind with the lost ref and origin's summary for it as the reason", (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  addWeed(dir, 'src/a.ts:1');
  sync(openClone(dir), { attempts: 1 });
  moveWhileMarked(remote, 'moving', true);
  addWeed(dir, 'src/b.ts:1');

  const result = sync(openClone(dir), { attempts: 1 });

  assert.match(result.reason ?? '', /^refs\/tometo\/log: \[remote rejected\] \(.+\)$/);
});

function conflictedCloneFacingARace(t: TestContext): {
  readonly second: string;
  readonly remote: string;
  readonly path: string;
  readonly stray: string;
} {
  const { first, second, remote } = sharedPair(t);
  const path = eventPath('0f3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6');
  const stray = 'events/0f/not-an-event.json';
  writeToLogByHand(first, path, '{"from":"first"}');
  writeToLogByHand(first, stray, '{}');
  writeToLogByHand(second, path, '{"from":"second"}');
  writeCensus(first, fixtureGit(first, ['rev-parse', 'main']));
  sync(openClone(first), { attempts: 1 });
  addWeed(second, 'src/b.ts:1');
  moveWhileMarked(remote, 'moving', true);

  return { second, remote, path, stray };
}

test('a try that ends behind still reports the file it skipped', (t) => {
  const { second, stray } = conflictedCloneFacingARace(t);

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual([result.state, result.skipped], ['behind', [stray]]);
});

test('a file skipped on a try that ended behind is reported when the next try cannot reach origin', (t) => {
  const { second, remote, stray } = conflictedCloneFacingARace(t);

  const result = sync(openClone(second), {
    attempts: 2,
    wait: () => {
      renameSync(remote, `${remote}.away`);
    },
  });

  assert.deepEqual([result.state, result.skipped], ['offline', [stray]]);
});

test('a file skipped on a try that ended behind and again on the try that lands is reported once', (t) => {
  const { second, stray } = conflictedCloneFacingARace(t);

  const result = sync(openClone(second), { attempts: 2, wait: () => undefined });

  assert.deepEqual([result.state, result.skipped], ['synced', [stray]]);
});

test('a try whose push takes longer than the time allowed still reports what its merge found', async (t) => {
  const { second, path, stray } = conflictedCloneFacingARace(t);
  const port = await serve(t, silentServer);
  fixtureGit(second, ['remote', 'set-url', '--push', 'origin', `git://127.0.0.1:${port}/repo.git`]);

  const result = sync(openClone(second), { attempts: 1, timeoutMs: silentPushAllowedMs });

  assert.deepEqual(
    [result.state, result.reason, result.conflicts, result.skipped],
    ['offline', 'timed out', [path], [stray]],
  );
});

test('a try whose census another sync in this repository moved first still reports what its merge found', (t) => {
  const { second, path, stray } = conflictedCloneFacingARace(t);
  anotherSyncMovesTheCensusFirst(t, second, fixtureGit(second, ['rev-parse', `${logRef}^{commit}`]));

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual([result.state, result.conflicts, result.skipped], ['behind', [path], [stray]]);
});

test('a try whose push fails before it reaches origin still reports what its merge found', (t) => {
  const { second, path, stray } = conflictedCloneFacingARace(t);
  fixtureGit(second, ['remote', 'set-url', '--push', 'origin', 'http://127.0.0.1:9/repo.git']);

  const result = sync(openClone(second), { attempts: 1, timeoutMs: 10_000 });

  assert.deepEqual([result.state, result.conflicts, result.skipped], ['offline', [path], [stray]]);
});

test('a try that ends behind still reports the conflict its merge found', (t) => {
  const { second, path } = conflictedCloneFacingARace(t);

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual([result.state, result.conflicts], ['behind', [path]]);
});

test('a conflict found on a try that ended behind is reported by the try that lands', (t) => {
  const { second, path } = conflictedCloneFacingARace(t);

  const result = sync(openClone(second), { attempts: 2, wait: () => undefined });

  assert.deepEqual([result.state, result.conflicts], ['synced', [path]]);
});

test('a repository whose origin keeps moving is behind after its attempts, and one sync after the race holds every event', (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  moveWhileMarked(remote, 'moving', false);
  addWeed(first, 'src/b.ts:1');
  const raced: string[] = [];

  const result = sync(openClone(first), {
    attempts: 3,
    wait: () => {
      const where = `src/raced-${String(raced.length)}.ts:1`;
      raced.push(where);
      rmSync(join(remote, 'moving'));
      addWeed(second, where);
      assert.equal(sync(openClone(second), { attempts: 1 }).state, 'synced');
      writeFileSync(join(remote, 'moving'), '');
    },
  });
  rmSync(join(remote, 'moving'));
  const after = sync(openClone(first), { attempts: 1 });

  assert.deepEqual(
    [result.state, raced.length, after.state, wheres(first), fixtureGit(remote, ['rev-parse', logRef])],
    ['behind', 2, 'synced', ['src/a.ts:1', 'src/b.ts:1', ...raced], fixtureGit(first, ['rev-parse', logRef])],
  );
});

test('a merge whose log another writer moves under each of its tries gives up after that many and says the log kept moving', (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  addWeed(second, 'src/b.ts:1');
  fixtureGit(second, ['fetch', '-q', remote, '+refs/tometo/*:refs/tometo-local/shared/*']);
  const { spawnSync } = childProcess;
  let imports = 0;
  const spawned = t.mock.method(childProcess, 'spawnSync', (...args: readonly unknown[]): unknown => {
    const [, gitArgs] = args;

    if (Array.isArray(gitArgs) && gitArgs.includes('fast-import')) {
      imports += 1;
      const tip = fixtureGit(second, ['rev-parse', logRef]);
      fixtureGit(second, [
        'update-ref',
        logRef,
        fixtureGit(second, ['commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'moved']),
      ]);
    }

    return Reflect.apply(spawnSync, childProcess, args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawned.mock.restore();
    syncBuiltinESMExports();
  });

  assert.throws(() => mergeShared(openClone(second), 3), {
    message: 'refs/tometo/log kept moving; 3 tries to merge the shared log failed',
  });
  assert.equal(imports, 3);
});

test("a move of the log to origin's that fails while the log has not moved stops the sync with what git said", (t) => {
  const { first, second } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  mkdirSync(join(second, '.git', 'refs', 'tometo'), { recursive: true });
  writeFileSync(join(second, '.git', 'refs', 'tometo', 'log.lock'), '');

  assert.throws(() => sync(openClone(second), { attempts: 1 }), {
    message: /^git update-ref refs\/tometo\/log \S+ \S+: .*cannot lock ref 'refs\/tometo\/log'/s,
  });
});

function waitsOfThreeLostTries(t: TestContext, random: number): readonly number[] {
  const dir = planted(t);
  const remote = bareRemote(dir);
  addWeed(dir, 'src/a.ts:1');
  sync(openClone(dir), { attempts: 1 });
  moveWhileMarked(remote, 'moving', false);
  addWeed(dir, 'src/b.ts:1');
  const waits: number[] = [];
  t.mock.method(Math, 'random', () => random);

  sync(openClone(dir), { attempts: 3, wait: (ms) => waits.push(ms) });

  return waits;
}

test('a sync waits half a second before its second try and one before its third at the least jitter', (t) => {
  assert.deepEqual(waitsOfThreeLostTries(t, 0), [500, 1000]);
});

test('a sync waits under one and a half seconds before its second try and under three before its third at the most jitter', (t) => {
  const waits = waitsOfThreeLostTries(t, 0.999);

  assert.deepEqual(
    waits.map((ms, index) => ms > 1400 * 2 ** index && ms < 1500 * 2 ** index),
    [true, true],
    String(waits),
  );
});

test('a sleep holds the thread for the time given', () => {
  const started = performance.now();

  sleep(100);

  const held = performance.now() - started;
  assert.ok(held >= 90, `held for ${String(held)} ms`);
});

test('a fetch that finds the shared log locked by another sync in this repository waits, tries again, and lands', (t) => {
  const { first, second } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  const lock = join(second, '.git', 'refs', 'tometo-local', 'shared', 'log.lock');
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, '');

  const result = sync(openClone(second), {
    attempts: 2,
    wait: () => {
      rmSync(lock);
    },
  });

  assert.deepEqual([result.state, wheres(second)], ['synced', ['src/a.ts:1']]);
});

function syncProcess(
  dir: string,
  args: readonly string[] = [],
): Promise<{ readonly status: number | null; readonly stdout: string }> {
  return scriptProcess(gardenScript, dir, ['sync', ...args]);
}

test('two syncs of one repository at once both end synced or behind, and no event is lost', async (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  addWeed(second, 'src/b.ts:1');
  addWeed(second, 'src/c.ts:1');

  const runs = await Promise.all([syncProcess(second), syncProcess(second)]);
  sync(openClone(second), { attempts: 1 });
  sync(openClone(first), { attempts: 1 });

  assert.deepEqual(
    [
      runs.map(({ status, stdout }) => [
        status,
        ['synced', 'behind'].some((state) => stdout.includes(`"shared":"${state}"`)),
      ]),
      wheres(first),
      fixtureGit(remote, ['rev-parse', logRef]),
    ],
    [
      [
        [0, true],
        [0, true],
      ],
      ['src/a.ts:1', 'src/b.ts:1', 'src/c.ts:1'],
      fixtureGit(first, ['rev-parse', logRef]),
    ],
  );
});

test('syncs of one repository at once that each move its log to the shared log all exit 0', async (t) => {
  const { first, second } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });

  const runs = await Promise.all(Array.from({ length: 4 }, () => syncProcess(second)));

  assert.deepEqual(
    runs.map(({ status }) => status),
    [0, 0, 0, 0],
  );
});

test('syncs of one repository at once that each adopt the shared census all exit 0', async (t) => {
  const { first, second } = sharedPair(t);
  writeCensus(first, fixtureGit(first, ['rev-parse', 'main']));
  sync(openClone(first), { attempts: 1 });

  const runs = await Promise.all(Array.from({ length: 4 }, () => syncProcess(second)));

  assert.deepEqual(
    [runs.map(({ status }) => status), fixtureGit(second, ['rev-parse', censusRef])],
    [[0, 0, 0, 0], fixtureGit(first, ['rev-parse', censusRef])],
  );
});

test('syncs of one repository at once that each record the same pending census all exit 0', async (t) => {
  const dir = planted(t);
  const sha = fixtureGit(dir, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: dir }, sha, censusText(sha));
  const pending = fixtureGit(dir, ['rev-parse', `refs/tometo-local/pending/${sha}`]);

  const runs = await Promise.all(Array.from({ length: 4 }, () => syncProcess(dir, ['--census', sha])));

  assert.deepEqual(
    [
      runs.map(({ status }) => status),
      fixtureGit(dir, ['rev-parse', censusRef]),
      fixtureGit(dir, ['for-each-ref', 'refs/tometo-local/pending']),
    ],
    [[0, 0, 0, 0], pending, ''],
  );
});

test("a sync whose fetch finds a fetched ref's lock left behind ends behind with git's reason", (t) => {
  const dir = planted(t);
  bareRemote(dir);
  addWeed(dir, 'src/a.ts:1');
  sync(openClone(dir), { attempts: 1 });
  mkdirSync(join(dir, '.git', 'refs', 'tometo-local', 'shared'), { recursive: true });
  writeFileSync(join(dir, '.git', 'refs', 'tometo-local', 'shared', 'log.lock'), '');

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.reason?.includes("cannot lock ref 'refs/tometo-local/shared/log'")],
    ['behind', true],
  );
});

test("a sync whose fetch finds a fetched shared bed's lock left behind ends behind with git's reason", (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  addWeed(dir, 'src/a.ts:1');
  sync(openClone(dir), { attempts: 1 });
  fixtureGit(dir, ['push', '-q', remote, 'HEAD:refs/heads/tometo/beds/any-type']);
  mkdirSync(join(dir, '.git', 'refs', 'tometo-local', 'shared-beds'), { recursive: true });
  writeFileSync(join(dir, '.git', 'refs', 'tometo-local', 'shared-beds', 'any-type.lock'), '');

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.reason?.includes("cannot lock ref 'refs/tometo-local/shared-beds/any-type'")],
    ['behind', true],
  );
});

test('an atomic push origin refused one ref of for its own reason lost no race, though the other ref reports the failed transaction', () => {
  const porcelain = [
    '!\trefs/tometo/log:refs/tometo/log\t[remote rejected] (atomic transaction failed)',
    '!\trefs/tometo/census:refs/tometo/census\t[remote rejected] (pre-receive hook declined)',
  ].join('\n');

  assert.equal(lostRaceOf(porcelain), undefined);
});

test('a push origin refused for a reason that only mentions a lock lost no race; one git could not lock a ref for did', () => {
  assert.deepEqual(
    [
      lostRaceOf('!\trefs/tometo/log:refs/tometo/log\t[remote rejected] (repository is locked for maintenance)'),
      lostRaceOf("!\trefs/tometo/log:refs/tometo/log\t[remote rejected] (cannot lock ref 'refs/tometo/log': x)"),
    ],
    [undefined, "refs/tometo/log: [remote rejected] (cannot lock ref 'refs/tometo/log': x)"],
  );
});
