import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { readStrategies } from './store-git-objects.ts';
import { logRef, openClone } from './store-log.ts';
import { censusRef, writePendingCensus } from './store-census.ts';
import { sync } from './store-sync.ts';
import { writeToLogByHand } from './test-log.ts';
import { commit, fixtureGit, inRunReadingThrough, startedCommands, startedGits } from './test-repo.ts';
import { bareRemote, censusText, planted, sharedPair } from './test-garden.ts';
import { addWeed, bedFromMain, cli } from './test-weeds.ts';

// Two clones with a weed each to share; the second also holds a tended close with its bed and a pending census.
function withALogACensusAndABedToShare(t: TestContext): {
  readonly first: string;
  readonly second: string;
  readonly base: string;
} {
  const { first, second } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  addWeed(second, 'src/b.ts:1');
  const tip = commit(bedFromMain(second, 'any-type'), { 'checks/any-type.mjs': 'export {};\n' });
  fixtureGit(second, ['config', 'tometo.share', 'false']);
  assert.equal(cli(second, ['claim', '--class', 'any-type']).status, 0);
  const closed = cli(second, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    `tometo/any-type@${tip}`,
    '--check',
    'checks/any-type.mjs',
  ]);
  assert.equal(closed.status, 0, closed.stderr);
  fixtureGit(second, ['config', 'tometo.share', 'true']);
  const base = fixtureGit(second, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: second }, base, censusText(base));

  return { first, second, base };
}

test('a sync turns the hooks and signing off for the gits that write, and for none of those that only read', (t) => {
  const { first, second, base } = withALogACensusAndABedToShare(t);
  writeToLogByHand(first, 'garden.json', '{ "format": 1 }');
  sync(openClone(first), { attempts: 1 });
  // With the key set, the sync also asks git remote get-url.
  fixtureGit(second, ['config', 'transfer.credentialsInUrl', 'die']);
  const started = startedGits(t);

  inRunReadingThrough('spawn', () => sync(openClone(second), { attempts: 1, census: base }));

  assert.ok(started().some(({ args }) => args.includes('get-url')));
  const turnsHooksOff = (args: readonly string[]): boolean => args.some((arg) => arg.startsWith('core.hooksPath='));
  const commands = (which: (args: readonly string[]) => boolean): readonly (string | undefined)[] =>
    [
      ...new Set(
        started()
          .map(({ args }) => args)
          .filter(which)
          .map((args) => args.find((arg) => /^[a-z][a-z-]*$/.test(arg))),
      ),
    ].sort();
  assert.deepEqual(
    [commands(turnsHooksOff), commands((args) => !turnsHooksOff(args))],
    [
      ['fast-import', 'fetch', 'push', 'update-ref'],
      [
        ...['cat-file', 'config', 'diff-tree', 'for-each-ref', 'log', 'ls-tree', 'merge-base', 'reflog', 'remote'],
        ...['rev-list', 'rev-parse', 'symbolic-ref'],
      ],
    ],
  );
});

test('every push a sync starts names only the garden log, the census or a bed, and never a bed with the log', (t) => {
  const { first, second, base } = withALogACensusAndABedToShare(t);
  const started = startedGits(t);

  sync(openClone(first), { attempts: 1 });
  sync(openClone(second), { attempts: 1, census: base });
  sync(openClone(first), { attempts: 1 });
  const pushes = started()
    .map(({ args }) => args)
    .filter((args) => args.includes('push'));

  assert.deepEqual(
    pushes.map((args) => args.slice(args.indexOf('--end-of-options') + 2).map((refspec) => refspec.split(':')[1])),
    [[logRef], [logRef, censusRef], ['refs/heads/tometo/beds/any-type']],
  );
});

for (const strategy of readStrategies) {
  test(`a sync whose origin already holds the local log fetches, lists the beds and stops, with no merge and no push, reading through ${strategy}`, (t) => {
    const dir = planted(t);
    bareRemote(dir);
    sync(openClone(dir), { attempts: 1 });
    const started = startedCommands(t);

    const result = inRunReadingThrough(strategy, () => sync(openClone(dir), { attempts: 1 }));

    assert.deepEqual(
      [result.state, started],
      [
        'synced',
        strategy === 'spawn'
          ? ['rev-parse', 'rev-parse', 'config', 'remote', 'fetch', 'for-each-ref', 'cat-file']
          : ['rev-parse', 'cat-file', 'config', 'remote', 'fetch', 'for-each-ref'],
      ],
    );
  });
}

test('a sync of a checkout with no origin lists its remotes and stops, with no further config read', (t) => {
  const dir = planted(t);
  const started = startedCommands(t);

  const result = inRunReadingThrough('spawn', () => sync(openClone(dir), { attempts: 1 }));

  assert.deepEqual([result.state, started], ['local', ['rev-parse', 'rev-parse', 'config', 'remote']]);
});

test('a sync that pushes a weed and gives back no claim fetches, compares the logs, reads the weed, lists the beds and pushes, and never reads the whole log', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  sync(openClone(dir), { attempts: 1 });
  addWeed(dir, 'src/a.ts:1');
  const started = startedCommands(t);

  const result = inRunReadingThrough('spawn', () => sync(openClone(dir), { attempts: 1 }));

  assert.deepEqual(
    [result.state, started],
    [
      'synced',
      [
        'rev-parse',
        'rev-parse',
        'config',
        'remote',
        'fetch',
        'for-each-ref',
        'cat-file',
        'diff-tree',
        'merge-base',
        'cat-file',
        'push',
      ],
    ],
  );
});
