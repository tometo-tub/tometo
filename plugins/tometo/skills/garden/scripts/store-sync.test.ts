import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { eventPath } from './log.ts';
import { isRecord } from './log-fields.ts';
import { logRef, openClone } from './store-log.ts';
import { censusRef, pendingCensusRef, writePendingCensus } from './store-census.ts';
import { isShared, sync } from './store-sync.ts';
import { writeEntriesToLogByHand, writeToLogByHand } from './test-log.ts';
import { commit, fixtureGit, repo } from './test-repo.ts';
import { serve, silentServer } from './test-serve.ts';
import { bareRemote, censusText, planted, remoteHook, sharedPair, runGarden } from './test-garden.ts';
import { addWeed, tendedBed, wheres } from './test-weeds.ts';

test('a clone with no origin stays local and keeps its log as it was', (t) => {
  const dir = planted(t);
  const tip = fixtureGit(dir, ['rev-parse', logRef]);

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual([result.state, fixtureGit(dir, ['rev-parse', logRef])], ['local', tip]);
});

test("a clone with an origin pushes its log to the origin's refs/tometo/log", (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  addWeed(dir, 'src/a.ts:1');

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, fixtureGit(remote, ['rev-parse', logRef])],
    ['synced', fixtureGit(dir, ['rev-parse', logRef])],
  );
});

test('a checkout that sets tometo.share to false keeps the garden local and pushes nothing', (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  fixtureGit(dir, ['config', 'tometo.share', 'false']);

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual([result.state, fixtureGit(remote, ['for-each-ref', 'refs/tometo'])], ['local', '']);
});

test('a new repository whose origin holds a shared log takes that log as its own', (t) => {
  const first = planted(t);
  const remote = bareRemote(first);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  const second = planted(t);
  fixtureGit(second, ['remote', 'add', 'origin', remote]);

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual(
    [result.state, fixtureGit(second, ['rev-parse', logRef])],
    ['synced', fixtureGit(remote, ['rev-parse', logRef])],
  );
});

test('a repository that takes the shared log as its own counts no event as pushed', (t) => {
  const { first, second } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });

  assert.equal(sync(openClone(second), { attempts: 1 }).pushedEvents, 0);
});

test('the first sync to an origin with no shared log counts every event it pushed', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  addWeed(dir, 'src/a.ts:1');
  addWeed(dir, 'src/b.ts:1');

  assert.equal(sync(openClone(dir), { attempts: 1 }).pushedEvents, 2);
});

test('a sync whose origin already holds the local log counts no event as pushed', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  addWeed(dir, 'src/a.ts:1');
  sync(openClone(dir), { attempts: 1 });

  assert.equal(sync(openClone(dir), { attempts: 1 }).pushedEvents, 0);
});

test('a garden in a repository of SHA-256 objects counts the events its first sync pushed', (t) => {
  const dir = repo(t);
  fixtureGit(dir, ['init', '-q', '--object-format=sha256', '-b', 'main', join(dirname(dir), 'sha256')]);
  const checkout = join(dirname(dir), 'sha256');
  fixtureGit(checkout, ['config', 'user.name', 'test']);
  fixtureGit(checkout, ['config', 'user.email', 'test@example.com']);
  commit(checkout, { 'src/a.ts': 'export const a = 1;\n' });
  const opened = runGarden(checkout, ['open', '--base', 'main']);
  assert.equal(opened.status, 0, opened.stderr);
  fixtureGit(dirname(dir), ['init', '-q', '--bare', '--object-format=sha256', 'remote.git']);
  fixtureGit(checkout, ['remote', 'add', 'origin', join(dirname(dir), 'remote.git')]);
  addWeed(checkout, 'src/a.ts:1');

  assert.equal(sync(openClone(checkout), { attempts: 1 }).pushedEvents, 1);
});

test('a repository whose log already holds the shared log pushes its own log as it is, without a merge', (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  addWeed(dir, 'src/a.ts:1');
  sync(openClone(dir), { attempts: 1 });
  addWeed(dir, 'src/b.ts:1');
  const tip = fixtureGit(dir, ['rev-parse', logRef]);

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, fixtureGit(dir, ['rev-parse', logRef]), fixtureGit(remote, ['rev-parse', logRef])],
    ['synced', tip, tip],
  );
});

test('a sync that merges a shared log holding a weed the repository lacks counts only its own weed as pushed, and lists no conflict', (t) => {
  const { first, second } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  addWeed(second, 'src/b.ts:1');

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual([result.state, result.pushedEvents, result.conflicts], ['synced', 1, []]);
});

test("a repository takes a shared log whose garden.json holds this version's format in other bytes", (t) => {
  const { first, second, remote } = sharedPair(t);
  writeToLogByHand(first, 'garden.json', '{ "format": 1 }');
  fixtureGit(first, ['push', '-q', remote, `${logRef}:${logRef}`]);

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.skipped, fixtureGit(second, ['rev-parse', logRef])],
    ['synced', [], fixtureGit(remote, ['rev-parse', logRef])],
  );
});

test('a file the shared log and the local log hold with different content keeps the shared content and is listed as a conflict', (t) => {
  const { first, second } = sharedPair(t);
  const path = eventPath('0f3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6');
  writeToLogByHand(first, path, '{"from":"first"}');
  writeToLogByHand(second, path, '{"from":"second"}');
  sync(openClone(first), { attempts: 1 });

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual([result.conflicts, fixtureGit(second, ['show', `${logRef}:${path}`])], [[path], '{"from":"first"}']);
});

test('a file in the shared log that is not an event file is named and not copied', (t) => {
  const { first, second } = sharedPair(t);
  const stray = 'events/0f/not-an-event.json';
  writeToLogByHand(first, stray, '{}');
  sync(openClone(first), { attempts: 1 });

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual(
    [result.skipped, fixtureGit(second, ['ls-tree', '-r', '--name-only', logRef])],
    [[stray], 'garden.json'],
  );
});

test('a submodule at an event path in the shared log is named and not copied when the repository merges events of its own', (t) => {
  const { first, second } = sharedPair(t);
  const path = eventPath('0f3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6');
  writeEntriesToLogByHand(first, [`160000 ${fixtureGit(first, ['rev-parse', 'HEAD'])}\t${path}`]);
  sync(openClone(first), { attempts: 1 });
  addWeed(second, 'src/b.ts:1');

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual([result.state, result.skipped], ['synced', [path]]);
});

test("a shared log whose tip on origin is an annotated tag of a log commit merges with the repository's own events", (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  fixtureGit(first, ['tag', '-a', '-m', 'x', 'log-tag', logRef]);
  fixtureGit(first, ['push', '-q', remote, `refs/tags/log-tag:${logRef}`]);
  addWeed(second, 'src/b.ts:1');

  const result = sync(openClone(second), { attempts: 1 });

  assert.equal(result.state, 'synced');
});

test('an origin that cannot be reached leaves the repository offline, with what git said', (t) => {
  const dir = planted(t);
  fixtureGit(dir, ['remote', 'add', 'origin', join(dirname(dir), 'missing.git')]);
  const tip = fixtureGit(dir, ['rev-parse', logRef]);

  const result = sync(openClone(dir), { attempts: 1 });

  assert.equal(result.state, 'offline');
  assert.match(result.reason, /^fatal: '.*missing\.git' does not appear to be a git repository$/);
  assert.equal(fixtureGit(dir, ['rev-parse', logRef]), tip);
});

test('a sync that left the repository offline has not shared what the repository holds', (t) => {
  const dir = planted(t);
  fixtureGit(dir, ['remote', 'add', 'origin', join(dirname(dir), 'missing.git')]);

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual([result.state, isShared(result)], ['offline', false]);
});

test('a repository whose garden log is gone is refused by a sync, naming the repository and the fix', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  fixtureGit(dir, ['update-ref', '-d', logRef]);

  assert.throws(() => sync(openClone(dir), { attempts: 1 }), {
    message: /^no garden in .*repo; run garden\.ts open first$/,
  });
});

test('an origin whose hook declines the push leaves the repository read-only, with what the hook said', (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  remoteHook(remote, 'pre-receive', 'echo "refs/tometo is closed here"\nexit 1');
  addWeed(dir, 'src/a.ts:1');

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual([result.state, result.reason], ['read-only', 'remote: refs/tometo is closed here']);
});

test('a sync whose push the origin declines names no bed as left out', (t) => {
  const dir = planted(t);
  remoteHook(bareRemote(dir), 'pre-receive', 'exit 1');
  addWeed(dir, 'src/a.ts:1');

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual([result.state, result.notes], ['read-only', []]);
});

// A clone with an event to push, whose origin holds a shared census that is not a census.
function originWithNoCensus(t: TestContext): { readonly dir: string; readonly remote: string } {
  const dir = planted(t);
  const remote = bareRemote(dir);
  const notACensus = fixtureGit(dir, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: dir }, notACensus, '{"rev":"main"}\n');
  fixtureGit(dir, ['push', '-q', remote, `+${pendingCensusRef(notACensus)}:${censusRef}`]);
  fixtureGit(dir, ['update-ref', '-d', pendingCensusRef(notACensus)]);
  addWeed(dir, 'src/a.ts:1');

  return { dir, remote };
}

test('a sync whose push the origin declines still notes the shared census it left out', (t) => {
  const { dir, remote } = originWithNoCensus(t);
  remoteHook(remote, 'pre-receive', 'exit 1');

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.notes],
    [
      'read-only',
      [`the shared ${censusRef} on origin is not a census; it was left out, and the next census replaces it`],
    ],
  );
});

test('a sync whose push did not reach origin notes nothing of the census', (t) => {
  const { dir } = originWithNoCensus(t);
  fixtureGit(dir, ['remote', 'set-url', '--push', 'origin', 'http://127.0.0.1:9/repo.git']);

  const result = sync(openClone(dir), { attempts: 1, timeoutMs: 10_000 });

  assert.deepEqual([result.state, result.notes], ['offline', []]);
});

// The log's push lands and leaves origin no repository, so the bed's push fails with git's reason, which names the
// origin's path, unprintable character and all.
test('a sync notes the shared census it left out, then the census it kept local, then the bed it could not push', (t) => {
  const { dir } = tendedBed(t, { 'checks/any-type.mjs': 'export {};\n' });
  const remote = join(dirname(dir), 'remote‮.git');
  fixtureGit(dirname(dir), ['init', '-q', '--bare', remote]);
  fixtureGit(dir, ['remote', 'add', 'origin', remote]);
  fixtureGit(dir, ['push', '-q', 'origin', 'main']);
  const notACensus = fixtureGit(dir, ['rev-parse', 'HEAD']);
  writePendingCensus({ path: dir }, notACensus, '{"rev":"main"}\n');
  fixtureGit(dir, ['push', '-q', remote, `+${pendingCensusRef(notACensus)}:${censusRef}`]);
  fixtureGit(dir, ['update-ref', '-d', pendingCensusRef(notACensus)]);
  const unpushed = commit(dir, { 'src/c.ts': 'export const c = 3;\n' });
  writePendingCensus({ path: dir }, unpushed, censusText(unpushed));
  remoteHook(remote, 'post-receive', 'rm HEAD');

  const result = sync(openClone(dir), { attempts: 1, census: unpushed });

  assert.deepEqual(
    [result.state, result.notes],
    [
      'synced',
      [
        `the shared ${censusRef} on origin is not a census; it was left out, and the next census replaces it`,
        `the census of ${unpushed} stays local: no branch fetched from origin holds that commit`,
        `any-type: fatal: '${remote.replace('‮', '\\u{202e}')}' does not appear to be a git repository`,
      ],
    ],
  );
});

test('a push the origin declines counts no event as pushed', (t) => {
  const dir = planted(t);
  remoteHook(bareRemote(dir), 'pre-receive', 'exit 1');
  addWeed(dir, 'src/a.ts:1');

  assert.equal(sync(openClone(dir), { attempts: 1 }).pushedEvents, 0);
});

test('an origin that takes the connection and never answers leaves the repository offline once the time is up', async (t) => {
  const dir = planted(t);
  const port = await serve(t, silentServer);
  fixtureGit(dir, ['remote', 'add', 'origin', `git://127.0.0.1:${port}/repo.git`]);
  const started = Date.now();

  const result = sync(openClone(dir), { attempts: 1, timeoutMs: 1000 });

  assert.deepEqual([result.state, result.reason, Date.now() - started < 10_000], ['offline', 'timed out', true]);
});

test('a push URL that takes the connection and never answers leaves the repository offline once the time is up', async (t) => {
  const dir = planted(t);
  bareRemote(dir);
  const port = await serve(t, silentServer);
  fixtureGit(dir, ['remote', 'set-url', '--push', 'origin', `git://127.0.0.1:${port}/repo.git`]);
  addWeed(dir, 'src/a.ts:1');
  const started = Date.now();

  const result = sync(openClone(dir), { attempts: 1, timeoutMs: 1000 });

  assert.deepEqual([result.state, result.reason, Date.now() - started < 10_000], ['offline', 'timed out', true]);
});

test('a push URL nobody listens on leaves the repository offline with what git said, not read-only', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  fixtureGit(dir, ['remote', 'set-url', '--push', 'origin', 'http://127.0.0.1:9/repo.git']);
  addWeed(dir, 'src/a.ts:1');

  const result = sync(openClone(dir), { attempts: 1, timeoutMs: 10_000 });

  assert.deepEqual(
    [result.state, result.reason?.startsWith("fatal: unable to access 'http://127.0.0.1:9/repo.git/': ")],
    ['offline', true],
  );
});

test('a push that fails though the origin took every ref leaves the repository offline with what git said, not read-only', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  addWeed(dir, 'src/a.ts:1');
  const { spawnSync } = childProcess;
  const spawned = t.mock.method(childProcess, 'spawnSync', (...args: readonly unknown[]): unknown => {
    const [, gitArgs] = args;
    const result: unknown = Reflect.apply(spawnSync, childProcess, args);

    return Array.isArray(gitArgs) && gitArgs.includes('push') && isRecord(result)
      ? { ...result, status: 1, stderr: 'fatal: the remote end hung up unexpectedly\n' }
      : result;
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawned.mock.restore();
    syncBuiltinESMExports();
  });

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual([result.state, result.reason], ['offline', 'fatal: the remote end hung up unexpectedly']);
});

test('an origin that asks for credentials leaves the repository offline with what git said, without waiting for input', async (t) => {
  const dir = planted(t);
  const port = await serve(
    t,
    'require("node:http").createServer((q, s) => { s.writeHead(401, { "WWW-Authenticate": "Basic realm=garden" }); s.end(); }).listen(0, "127.0.0.1", function () { process.stdout.write(String(this.address().port)); });',
  );
  fixtureGit(dir, ['remote', 'add', 'origin', `http://127.0.0.1:${port}/repo.git`]);

  const result = sync(openClone(dir), { attempts: 1, timeoutMs: 10_000 });

  assert.deepEqual([result.state, result.reason], ['offline', 'fatal: unable to get password from user']);
});

test('a shared log in another format stops the sync with an error naming both formats, and changes nothing', (t) => {
  const { first, second, remote } = sharedPair(t);
  writeToLogByHand(first, 'garden.json', '{"format":2}');
  fixtureGit(first, ['push', '-q', remote, `${logRef}:${logRef}`]);
  addWeed(second, 'src/a.ts:1');
  const tip = fixtureGit(second, ['rev-parse', logRef]);

  assert.throws(() => sync(openClone(second), { attempts: 1 }), {
    message: 'the shared refs/tometo/log is in format 2 and this version reads format 1; update tometo',
  });
  assert.equal(fixtureGit(second, ['rev-parse', logRef]), tip);
});

const notAGardenLog =
  'the shared refs/tometo/log on origin is not a garden log (a commit holding garden.json); delete or fix it on origin';

test('a shared log that names no commit stops the sync with an error saying it is not a garden log', (t) => {
  const { first, second, remote } = sharedPair(t);
  fixtureGit(first, ['push', '-q', remote, `${logRef}^{tree}:${logRef}`]);
  addWeed(second, 'src/a.ts:1');

  assert.throws(() => sync(openClone(second), { attempts: 1 }), { message: notAGardenLog });
});

test('a shared log whose commit holds no garden.json stops the sync with an error saying it is not a garden log', (t) => {
  const { first, second, remote } = sharedPair(t);
  writeEntriesToLogByHand(first, [`0 ${'0'.repeat(40)}\tgarden.json`]);
  fixtureGit(first, ['push', '-q', remote, `${logRef}:${logRef}`]);
  addWeed(second, 'src/a.ts:1');

  assert.throws(() => sync(openClone(second), { attempts: 1 }), { message: notAGardenLog });
});

test('two clones that each added a weed both hold both weeds once each has synced after the other', (t) => {
  const first = planted(t);
  const remote = bareRemote(first);
  const second = planted(t);
  fixtureGit(second, ['remote', 'add', 'origin', remote]);
  addWeed(first, 'src/a.ts:1');
  addWeed(second, 'src/b.ts:1');

  sync(openClone(first), { attempts: 1 });
  sync(openClone(second), { attempts: 1 });
  sync(openClone(first), { attempts: 1 });

  assert.deepEqual(
    [wheres(first), wheres(second), fixtureGit(remote, ['rev-parse', logRef])],
    [['src/a.ts:1', 'src/b.ts:1'], ['src/a.ts:1', 'src/b.ts:1'], fixtureGit(first, ['rev-parse', logRef])],
  );
});
