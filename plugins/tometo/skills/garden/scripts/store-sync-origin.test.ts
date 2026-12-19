import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { inRun } from './store-git.ts';
import { logRef, openClone } from './store-log.ts';
import { sync } from './store-sync.ts';
import { git, startedGits } from './test-repo.ts';
import { bareRemote, planted, sharedPair } from './test-garden.ts';
import { addWeed, wheres } from './test-weeds.ts';

test('a repository set to sign every push still shares its log, unsigned', (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  git(dir, ['config', 'push.gpgSign', 'true']);
  addWeed(dir, 'src/a.ts:1');

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.reason, git(remote, ['for-each-ref', '--format=%(objectname)', logRef])],
    ['synced', undefined, git(dir, ['rev-parse', logRef])],
  );
});

test('an origin with a push URL of its own is fetched from its URL and pushed to its push URL', (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  const pushRemote = join(dirname(second), 'push.git');
  git(dirname(second), ['init', '-q', '--bare', pushRemote]);
  git(second, ['remote', 'set-url', '--push', 'origin', pushRemote]);
  addWeed(second, 'src/b.ts:1');

  sync(openClone(second), { attempts: 1 });

  assert.deepEqual(
    [wheres(second), git(pushRemote, ['rev-parse', logRef]), git(remote, ['rev-parse', logRef])],
    [['src/a.ts:1', 'src/b.ts:1'], git(second, ['rev-parse', logRef]), git(first, ['rev-parse', logRef])],
  );
});

test('an origin with two push URLs is pushed to at the first, as git remote get-url --push gives it', (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  git(second, ['remote', 'set-url', '--push', 'origin', remote]);
  git(second, ['remote', 'set-url', '--push', '--add', 'origin', join(dirname(second), 'missing.git')]);
  addWeed(second, 'src/b.ts:1');

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual([result.state, git(remote, ['rev-parse', logRef])], ['synced', git(second, ['rev-parse', logRef])]);
});

test('an origin URL that a url.<base>.insteadOf rewrites is fetched from and pushed to at the rewritten URL', (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  git(second, ['config', `url.${remote}.insteadOf`, 'garden-alias:origin']);
  git(second, ['remote', 'set-url', 'origin', 'garden-alias:origin']);
  addWeed(second, 'src/b.ts:1');

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual(
    [result.state, wheres(second), git(remote, ['rev-parse', logRef])],
    ['synced', ['src/a.ts:1', 'src/b.ts:1'], git(second, ['rev-parse', logRef])],
  );
});

test('an origin URL that a url.<base>.pushInsteadOf rewrites is fetched from as it is and pushed to rewritten', (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  const pushRemote = join(dirname(second), 'push.git');
  git(dirname(second), ['init', '-q', '--bare', pushRemote]);
  git(second, ['config', `url.${pushRemote}.pushInsteadOf`, remote]);
  addWeed(second, 'src/b.ts:1');

  sync(openClone(second), { attempts: 1 });

  assert.deepEqual(
    [wheres(second), git(pushRemote, ['rev-parse', logRef]), git(remote, ['rev-parse', logRef])],
    [['src/a.ts:1', 'src/b.ts:1'], git(second, ['rev-parse', logRef]), git(first, ['rev-parse', logRef])],
  );
});

test('an origin with a partial clone filter is synced at its URL, which git lists with the filter beside it', (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  git(second, ['config', 'remote.origin.partialclonefilter', 'blob:none']);
  addWeed(second, 'src/b.ts:1');

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual(
    [result.state, wheres(second), git(remote, ['rev-parse', logRef])],
    ['synced', ['src/a.ts:1', 'src/b.ts:1'], git(second, ['rev-parse', logRef])],
  );
});

test('an origin whose URL holds a password stays local when the checkout sets transfer.credentialsInUrl to die', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  git(dir, ['remote', 'set-url', 'origin', 'https://user:password@127.0.0.1:1/r.git']);
  git(dir, ['config', 'transfer.credentialsInUrl', 'die']);

  const result = sync(openClone(dir), { attempts: 1 });

  assert.equal(result.state, 'local');
});

test('an origin whose URL holds no password syncs when the checkout sets transfer.credentialsInUrl to die', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  git(dir, ['config', 'transfer.credentialsInUrl', 'die']);
  addWeed(dir, 'src/a.ts:1');

  const result = sync(openClone(dir), { attempts: 1 });

  assert.equal(result.state, 'synced');
});

test('a checkout with no origin stays local when another remote URL holds lines that read as origin', (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  git(dir, ['remote', 'remove', 'origin']);
  git(dir, ['config', 'remote.aaa.url', `x\norigin\t${remote} (fetch)\norigin\t${remote}`]);

  const result = sync(openClone(dir), { attempts: 1 });

  assert.equal(result.state, 'local');
});

test('a checkout with another remote that git lists before origin syncs with origin', (t) => {
  const { first, second, remote } = sharedPair(t);
  addWeed(first, 'src/a.ts:1');
  sync(openClone(first), { attempts: 1 });
  git(second, ['remote', 'add', 'a-mirror', join(dirname(second), 'missing.git')]);
  addWeed(second, 'src/b.ts:1');

  const result = sync(openClone(second), { attempts: 1 });

  assert.deepEqual(
    [result.state, wheres(second), git(remote, ['rev-parse', logRef])],
    ['synced', ['src/a.ts:1', 'src/b.ts:1'], git(second, ['rev-parse', logRef])],
  );
});

for (const [value, state] of [
  ['no', 'local'],
  ['off', 'local'],
  ['0', 'local'],
  ['', 'local'],
  ['yes', 'synced'],
  ['on', 'synced'],
  ['1', 'synced'],
  ['TRUE', 'synced'],
] as const) {
  test(`a checkout whose tometo.share is '${value}' reads as ${state}`, (t) => {
    const dir = planted(t);
    bareRemote(dir);
    git(dir, ['config', 'tometo.share', value]);

    const result = sync(openClone(dir), { attempts: 1 });

    assert.equal(result.state, state);
  });
}

test('a checkout that names tometo.share with no value shares the garden', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  appendFileSync(join(dir, '.git', 'config'), '[tometo]\n\tshare\n');

  const result = sync(openClone(dir), { attempts: 1 });

  assert.equal(result.state, 'synced');
});

test("a checkout whose tometo.share is not a boolean fails the sync with git's reason", (t) => {
  const dir = planted(t);
  bareRemote(dir);
  git(dir, ['config', 'tometo.share', 'maybe']);

  assert.throws(() => sync(openClone(dir), { attempts: 1 }), /bad boolean config value 'maybe' for 'tometo\.share'/);
});

function fetchArgs(t: TestContext, dir: string, env: NodeJS.ProcessEnv): readonly string[] {
  const started = startedGits(t);

  inRun(env, () => sync(openClone(dir), { attempts: 1 }));

  const fetch = started()
    .map(({ args }) => args)
    .find((args) => args.includes('fetch'));
  assert.ok(fetch !== undefined, 'the sync ran a fetch');

  return fetch;
}

const sshInBatchMode = 'core.sshCommand=ssh -o BatchMode=yes';

test('a fetch with no ssh command of the user runs ssh in batch mode, so ssh asks for no passphrase or host key', (t) => {
  const dir = planted(t);
  bareRemote(dir);

  assert.ok(fetchArgs(t, dir, process.env).includes(sshInBatchMode));
});

test('a fetch for a user who set core.sshCommand runs their ssh command as it is', (t) => {
  const dir = planted(t);
  bareRemote(dir);
  git(dir, ['config', 'core.sshCommand', 'ssh -i ~/.ssh/garden']);

  assert.ok(!fetchArgs(t, dir, process.env).includes(sshInBatchMode));
});

test("a fetch for a user who set core.sshCommand in the checkout's own config runs that ssh command", (t) => {
  const dir = planted(t);
  bareRemote(dir);
  git(dir, ['config', 'core.sshCommand', 'ssh -i ~/.ssh/garden']);

  assert.ok(fetchArgs(t, dir, process.env).includes('core.sshCommand=ssh -i ~/.ssh/garden'));
});

test("a fetch for a user who set core.sshCommand globally and in the checkout runs the checkout's", (t) => {
  const dir = planted(t);
  bareRemote(dir);
  git(dir, ['config', 'core.sshCommand', 'ssh -i ~/.ssh/garden']);
  const global = join(dir, '..', 'global.gitconfig');
  writeFileSync(global, '[maintenance]\n\tauto = false\n[core]\n\tsshCommand = ssh -i ~/.ssh/personal\n');

  assert.ok(
    fetchArgs(t, dir, { ...process.env, GIT_CONFIG_GLOBAL: global }).includes('core.sshCommand=ssh -i ~/.ssh/garden'),
  );
});

test('a fetch for a user who set GIT_SSH_COMMAND runs their ssh command as it is', (t) => {
  const dir = planted(t);
  bareRemote(dir);

  assert.ok(!fetchArgs(t, dir, { ...process.env, GIT_SSH_COMMAND: 'ssh -i ~/.ssh/garden' }).includes(sshInBatchMode));
});

// core.sshCommand outranks GIT_SSH, so setting it would drop the user's program.
test('a fetch for a user who set GIT_SSH runs their ssh program as it is', (t) => {
  const dir = planted(t);
  bareRemote(dir);

  assert.ok(!fetchArgs(t, dir, { ...process.env, GIT_SSH: 'plink' }).includes(sshInBatchMode));
});

test("a fetch for a user who set GIT_SSH and core.sshCommand in the checkout runs the checkout's, as git does", (t) => {
  const dir = planted(t);
  bareRemote(dir);
  git(dir, ['config', 'core.sshCommand', 'ssh -i ~/.ssh/garden']);

  assert.ok(fetchArgs(t, dir, { ...process.env, GIT_SSH: 'plink' }).includes('core.sshCommand=ssh -i ~/.ssh/garden'));
});
