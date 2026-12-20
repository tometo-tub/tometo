// Run: node --test store-beds.test.ts
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { logRef, openClone } from './store-log.ts';
import { sync } from './store-sync.ts';
import { commit, fixtureGit, startedCommands, startedGits } from './test-repo.ts';
import { serve, silentPushAllowedMs, silentServer } from './test-serve.ts';
import { bareRemote, planted, remoteHook, sharedPair, runGarden, gardenScript, writeCensus } from './test-garden.ts';
import { bedFromMain, cli, homeAt } from './test-weeds.ts';
import { bedBranch, bedFolder } from './garden-names.ts';
import { makeBed } from './garden-bed.ts';
import type { BedGuard } from './garden-host.ts';
import { fetchedBedRef, guardedBedRef } from './store-beds.ts';
import type { BedGuardCheck } from './store-beds.ts';

function gitTop(dir: string): string {
  return fixtureGit(dir, ['rev-parse', '--show-toplevel']);
}

interface Tended {
  readonly dir: string;
  readonly bed: string;
  readonly remote: string;
}

function bedRef(remote: string, weedClass = 'any-type'): string {
  return fixtureGit(remote, ['for-each-ref', '--format=%(objectname)', `refs/heads/tometo/beds/${weedClass}`]);
}

function withBed(t: TestContext): Tended {
  const dir = planted(t);
  const remote = bareRemote(dir);

  return { dir, bed: bedFromMain(dir, 'any-type'), remote };
}

function tend(
  place: Tended,
  files: Readonly<Record<string, string>>,
  where = 'src/a.ts:1',
  weedClass = 'any-type',
): string {
  const tip = commit(place.bed, files);
  const added = cli(place.dir, ['add', '--class', weedClass, '--where', where, '--source', 'census:x']);
  assert.equal(added.status, 0, added.stderr);
  const claimed = cli(place.dir, ['claim', '--class', weedClass]);
  assert.equal(claimed.status, 0, claimed.stderr);
  const closed = cli(place.dir, [
    'close-class',
    '--class',
    weedClass,
    '--tended',
    `tometo/${weedClass}@${tip.slice(0, 7)}`,
    '--check',
    Object.keys(files)[0] ?? '',
  ]);
  assert.equal(closed.status, 0, closed.stderr);

  return tip;
}

// A tended close and its bed that no sync has shared yet.
function tendedWhileLocal(
  t: TestContext,
  files: Readonly<Record<string, string>> = { 'checks/any-type.mjs': 'export {};\n' },
): Tended & { readonly tip: string } {
  const place = withBed(t);
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  const tip = tend(place, files);
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);

  return { ...place, tip };
}

test("a sync that shares a tended close puts its bed commit on the origin's refs/heads/tometo/beds/<class>", (t) => {
  const place = withBed(t);
  const tip = tend(place, { 'checks/any-type.mjs': 'export {};\n' });

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([result.state, bedRef(place.remote)], ['synced', tip]);
});

test("a tended close whose bed descends from the origin's bed moves that bed forward", (t) => {
  const place = withBed(t);
  tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  sync(openClone(place.dir), { attempts: 1 });
  const later = tend(place, { 'checks/any-type.mjs': 'export const later = 1;\n' }, 'src/b.ts:1');

  sync(openClone(place.dir), { attempts: 1 });

  assert.equal(bedRef(place.remote), later);
});

test("a tended close made in another clone is not pushed from this clone's own bed of the class", (t) => {
  const place = withBed(t);
  const other = planted(t);
  fixtureGit(other, ['remote', 'add', 'origin', place.remote]);
  fixtureGit(other, ['fetch', '-q', 'origin']);
  const otherBed = bedFromMain(other, 'any-type');
  const theirs = tend({ dir: other, bed: otherBed, remote: place.remote }, { 'checks/any-type.mjs': 'export {};\n' });
  commit(place.bed, { 'src/mine.ts': 'export const mine = 1;\n' });

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([result.state, result.notes, bedRef(place.remote)], ['synced', [], theirs]);
});

test('a bed branch moved past the commit its close names pushes nothing', (t) => {
  const place = withBed(t);
  tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  fixtureGit(place.remote, ['update-ref', '-d', 'refs/heads/tometo/beds/any-type']);
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  tend(place, { 'checks/any-type.mjs': 'export const again = 1;\n' }, 'src/b.ts:1');
  commit(place.bed, { 'src/later.ts': 'export const later = 1;\n' });
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([result.state, result.notes, bedRef(place.remote)], ['synced', [], '']);
});

test('a bed ref deleted on the origin after its close was shared is not pushed back', (t) => {
  const place = withBed(t);
  tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  sync(openClone(place.dir), { attempts: 1 });
  fixtureGit(place.remote, ['update-ref', '-d', 'refs/heads/tometo/beds/any-type']);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([result.state, result.notes, bedRef(place.remote)], ['synced', [], '']);
});

test('garden sync names a bed it left out on stderr', (t) => {
  const place = withBed(t);
  tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  fixtureGit(place.bed, ['reset', '-q', '--hard', 'HEAD~1']);
  tend(place, { 'checks/any-type.mjs': 'export const other = 1;\n' }, 'src/b.ts:1');

  const synced = runGarden(place.dir, ['sync']);

  assert.deepEqual(
    [synced.status, synced.stderr],
    [0, "garden: any-type: tometo/tend/any-type does not descend from origin's bed\n"],
  );
});

test("a bed the origin refuses leaves the log synced and is named with git's reason", (t) => {
  const place = withBed(t);
  remoteHook(
    place.remote,
    'pre-receive',
    'while read old new ref; do\n  case "$ref" in refs/heads/tometo/beds/*) echo "no beds here"; exit 1;; esac\ndone',
  );
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.notes, bedRef(place.remote), fixtureGit(place.remote, ['rev-parse', logRef])],
    [
      'synced',
      ['any-type: [remote rejected] (pre-receive hook declined)'],
      '',
      fixtureGit(place.dir, ['rev-parse', logRef]),
    ],
  );
});

// The log's push lands and leaves origin no repository, so the bed's push fails before git prints a line for its ref.
function bedPushFails(t: TestContext): Tended & { readonly tip: string } {
  const place = withBed(t);
  remoteHook(place.remote, 'post-receive', 'rm HEAD');
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  const tip = tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);

  return { ...place, tip };
}

function originBack(place: Tended): void {
  writeFileSync(join(place.remote, 'HEAD'), 'ref: refs/heads/main\n');
  rmSync(join(place.remote, 'hooks', 'post-receive'));
}

test("a bed whose push fails before git names its ref is named with git's reason", (t) => {
  const place = bedPushFails(t);

  const result = sync(openClone(place.dir), { attempts: 1 });
  originBack(place);

  assert.deepEqual(
    [result.state, result.notes.map((bed) => /^any-type: fatal: .+/.test(bed)), bedRef(place.remote)],
    ['synced', [true], ''],
    result.notes.join('\n'),
  );
});

test('a later sync pushes a bed whose push failed, though its close is already on origin', (t) => {
  const place = bedPushFails(t);
  sync(openClone(place.dir), { attempts: 1 });
  originBack(place);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([result.state, result.notes, bedRef(place.remote)], ['synced', [], place.tip]);
});

test('a bed a later sync pushed is not pushed back once origin deletes it', (t) => {
  const place = bedPushFails(t);
  sync(openClone(place.dir), { attempts: 1 });
  originBack(place);
  sync(openClone(place.dir), { attempts: 1 });
  fixtureGit(place.remote, ['update-ref', '-d', 'refs/heads/tometo/beds/any-type']);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([result.state, result.notes, bedRef(place.remote)], ['synced', [], '']);
});

test('a bed that landed unseen is not pushed back once origin deletes it', (t) => {
  const place = withBed(t);
  const tip = tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  sync(openClone(place.dir), { attempts: 1 });
  fixtureGit(place.dir, ['update-ref', 'refs/tometo-local/unpushed/beds/any-type', tip]);
  sync(openClone(place.dir), { attempts: 1 });
  fixtureGit(place.remote, ['update-ref', '-d', 'refs/heads/tometo/beds/any-type']);

  sync(openClone(place.dir), { attempts: 1 });

  assert.equal(bedRef(place.remote), '');
});

test('a bed that lands keeps a mark another sync moved to another commit while it pushed', (t) => {
  const place = bedPushFails(t);
  sync(openClone(place.dir), { attempts: 1 });
  originBack(place);
  const moved = fixtureGit(place.bed, ['rev-parse', 'HEAD~1']);
  remoteHook(
    place.remote,
    'post-receive',
    `unset GIT_DIR GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\ngit -C '${place.dir}' update-ref refs/tometo-local/unpushed/beds/any-type ${moved}`,
  );

  sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual(
    [
      bedRef(place.remote),
      fixtureGit(place.dir, ['for-each-ref', '--format=%(objectname)', 'refs/tometo-local/unpushed/']),
    ],
    [place.tip, moved],
  );
});

test('a bed whose push takes longer than the time allowed is named as timed out', async (t) => {
  const place = bedPushFails(t);
  sync(openClone(place.dir), { attempts: 1 });
  originBack(place);
  const port = await serve(t, silentServer);
  fixtureGit(place.dir, ['remote', 'set-url', '--push', 'origin', `git://127.0.0.1:${port}/repo.git`]);

  const result = sync(openClone(place.dir), { attempts: 1, timeoutMs: silentPushAllowedMs });

  assert.deepEqual([result.state, result.notes], ['synced', ['any-type: timed out']]);
});

function stopOnReceive(pidFile: string): string {
  const stop = `const { existsSync, readFileSync, rmSync } = require("node:fs"); const file = process.argv[1]; if (existsSync(file)) { const pid = Number(readFileSync(file, "utf8")); rmSync(file); process.kill(pid, "SIGKILL"); }`;

  return `'${process.execPath}' -e '${stop}' '${pidFile}'`;
}

test('a later sync pushes the bed of a close whose sync process stopped once its log landed', async (t) => {
  const place = withBed(t);
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  const tip = tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);
  const pidFile = join(place.remote, 'sync.pid');
  remoteHook(place.remote, 'post-receive', stopOnReceive(pidFile));
  const stopped = spawn(process.execPath, [gardenScript, 'sync'], { cwd: place.dir, stdio: 'ignore' });
  writeFileSync(pidFile, String(stopped.pid));
  await once(stopped, 'exit');
  const landed = fixtureGit(place.remote, ['rev-parse', logRef]) === fixtureGit(place.dir, ['rev-parse', logRef]);
  const before = bedRef(place.remote);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([landed, before, result.state, bedRef(place.remote)], [true, '', 'synced', tip]);
});

test('a bed made from a commit only a local branch holds stays local and is named', (t) => {
  const place = withBed(t);
  const unpushed = commit(place.dir, { 'src/private.ts': 'export const unpushed = 1;\n' });
  fixtureGit(place.dir, ['fetch', '-q', 'origin', 'main']);
  fixtureGit(place.bed, ['merge', '-q', '--ff-only', unpushed]);
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.notes, bedRef(place.remote)],
    [
      'synced',
      [
        'any-type: tometo/tend/any-type stays local: it would bring origin a commit this repository holds outside the garden',
      ],
      '',
    ],
  );
});

test('a bed made from a commit only a tag holds stays local and is named', (t) => {
  const place = withBed(t);
  commit(place.dir, { 'src/private.ts': 'export const unpushed = 1;\n' });
  fixtureGit(place.dir, ['tag', 'private']);
  fixtureGit(place.dir, ['reset', '-q', '--hard', 'HEAD~1']);
  fixtureGit(place.bed, ['merge', '-q', '--ff-only', 'private']);
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.notes, bedRef(place.remote)],
    [
      'synced',
      [
        'any-type: tometo/tend/any-type stays local: it would bring origin a commit this repository holds outside the garden',
      ],
      '',
    ],
  );
});

test("a bed stays local, and says why, while a worktree's branch with no commit yet keeps a reflog git cannot read", (t) => {
  const place = withBed(t);
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);
  const other = join(place.dir, '..', 'other');
  fixtureGit(place.dir, ['worktree', 'add', '-q', '--detach', other, 'main']);
  fixtureGit(other, ['checkout', '-q', '--orphan', 'fresh']);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.notes, bedRef(place.remote)],
    [
      'synced',
      [
        'any-type: tometo/tend/any-type stays local: a HEAD here is on a branch with no commit yet, and git cannot read ' +
          'the reflog it keeps, so the commits it holds are unknown',
      ],
      '',
    ],
  );
});

function signTipByHand(bed: string): void {
  const text = fixtureGit(bed, ['cat-file', 'commit', 'HEAD']);
  const signed = spawnSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], {
    cwd: bed,
    encoding: 'utf8',
    input: `${text.replace(/^(committer .*)$/m, '$1\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n fake\n -----END PGP SIGNATURE-----')}\n`,
  });
  fixtureGit(bed, ['update-ref', 'refs/heads/tometo/tend/any-type', signed.stdout.trim()]);
}

test("a sync reads a signed bed's commits without starting the program that checks signatures", (t) => {
  const place = withBed(t);
  const checked = join(dirname(place.dir), 'signature-checked');
  const gpg = join(dirname(place.dir), 'gpg.sh');
  writeFileSync(gpg, `#!/bin/sh\necho checked > '${checked}'\nexit 1\n`, { mode: 0o755 });
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  commit(place.bed, { 'checks/notes.txt': 'notes\n' });
  signTipByHand(place.bed);
  const tip = tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);
  fixtureGit(place.dir, ['config', 'log.showSignature', 'true']);
  fixtureGit(place.dir, ['config', 'gpg.program', gpg]);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([result.state, bedRef(place.remote), existsSync(checked)], ['synced', tip, false]);
});

test("a bed that adds a line holding the repository's path stays local and is named", (t) => {
  const place = withBed(t);
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  tend(place, { 'checks/any-type.mjs': `// made in ${realpathSync.native(place.dir)}\nexport {};\n` });
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.notes, bedRef(place.remote)],
    ['synced', ['any-type: tometo/tend/any-type stays local: it holds a path on this machine'], ''],
  );
});

function keptLocalForAPath(t: TestContext, make: (place: Tended) => void): readonly unknown[] {
  const place = withBed(t);
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  make(place);
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);

  const result = sync(openClone(place.dir), { attempts: 1 });

  return [result.state, result.notes, bedRef(place.remote)];
}

const keptForAPath = [
  'synced',
  ['any-type: tometo/tend/any-type stays local: it holds a path on this machine'],
  '',
] as const;

test("a bed that adds a line starting with ++ and holding the repository's path stays local", (t) => {
  assert.deepEqual(
    keptLocalForAPath(t, (place) => {
      tend(place, { 'checks/notes.txt': `++ built in ${realpathSync.native(place.dir)}\n` });
    }),
    keptForAPath,
  );
});

test("a bed that edits a file with no final newline, adding the repository's path as the hunk's last line, stays local", (t) => {
  assert.deepEqual(
    keptLocalForAPath(t, (place) => {
      commit(place.bed, { 'checks/notes.txt': 'old' });
      tend(place, { 'checks/notes.txt': `new\nbuilt in ${realpathSync.native(place.dir)}\n` });
    }),
    keptForAPath,
  );
});

test("a bed that adds a file git reads as binary, holding the repository's path, stays local", (t) => {
  assert.deepEqual(
    keptLocalForAPath(t, (place) => {
      tend(place, { 'checks/built.bin': `\0\0built in ${realpathSync.native(place.dir)}\0` });
    }),
    keptForAPath,
  );
});

test("a bed whose merge adds, in its resolution only, a line holding the repository's path stays local", (t) => {
  assert.deepEqual(
    keptLocalForAPath(t, (place) => {
      fixtureGit(place.bed, ['switch', '-q', '-c', 'side']);
      commit(place.bed, { 'checks/side.txt': 'side\n' });
      fixtureGit(place.bed, ['switch', '-q', 'tometo/tend/any-type']);
      commit(place.bed, { 'checks/main.txt': 'main\n' });
      fixtureGit(place.bed, ['merge', '-q', '--no-commit', 'side']);
      writeFileSync(join(place.bed, 'checks', 'merged.txt'), `built in ${realpathSync.native(place.dir)}\n`);
      fixtureGit(place.bed, ['add', '-A']);
      fixtureGit(place.bed, ['commit', '-q', '--no-edit']);
      fixtureGit(place.bed, ['branch', '-q', '-D', 'side']);
      tend(place, { 'checks/any-type.mjs': 'export {};\n' });
    }),
    keptForAPath,
  );
});

function notesNamingTheCheckout(place: Tended, notes = 'notes\n'): void {
  writeFileSync(join(place.bed, 'notes.txt'), notes);
  fixtureGit(place.bed, ['add', 'notes.txt']);
  fixtureGit(place.bed, ['commit', '-q', '-m', 'notes', '-m', `built in ${realpathSync.native(place.dir)}`]);
}

test("a bed whose commit message holds the repository's path stays local", (t) => {
  assert.deepEqual(
    keptLocalForAPath(t, (place) => {
      notesNamingTheCheckout(place);
      tend(place, { 'checks/any-type.mjs': 'export {};\n' });
    }),
    keptForAPath,
  );
});

test('a bed whose commit message holds a line that is the home folder, with more lines after it, stays local', (t) => {
  assert.deepEqual(
    keptLocalForAPath(t, (place) => {
      commit(place.bed, { 'checks/notes.txt': 'notes\n' });
      fixtureGit(place.bed, ['commit', '-q', '--amend', '-m', 'notes', '-m', 'gardener-home', '-m', 'built here']);
      tend(place, { 'checks/any-type.mjs': 'export {};\n' });
      homeAt(t, 'gardener-home');
    }),
    keptForAPath,
  );
});

function endTipMessageWithNoLineBreak(bed: string, lastLine: string): void {
  const text = fixtureGit(bed, ['cat-file', 'commit', 'HEAD']);
  const ended = spawnSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], {
    cwd: bed,
    encoding: 'utf8',
    input: `${text.slice(0, text.indexOf('\n\n'))}\n\nnotes\n\n${lastLine}`,
  });
  fixtureGit(bed, ['update-ref', 'refs/heads/tometo/tend/any-type', ended.stdout.trim()]);
}

test("a bed whose commit message ends, with no line break, in a line that is the repository's path stays local", (t) => {
  assert.deepEqual(
    keptLocalForAPath(t, (place) => {
      commit(place.bed, { 'checks/notes.txt': 'notes\n' });
      endTipMessageWithNoLineBreak(place.bed, realpathSync.native(place.dir));
      tend(place, { 'checks/any-type.mjs': 'export {};\n' });
    }),
    keptForAPath,
  );
});

test("a bed whose commit message holds the repository's path stays local under a later commit that ends by adding an empty file", (t) => {
  assert.deepEqual(
    keptLocalForAPath(t, (place) => {
      notesNamingTheCheckout(place);
      tend(place, { 'checks/any-type.mjs': 'export {};\n', 'empty.txt': '' });
    }),
    keptForAPath,
  );
});

test("a bed whose commit message holds the repository's path stays local under a later commit that ends by removing a line that reads as a hunk header", (t) => {
  assert.deepEqual(
    keptLocalForAPath(t, (place) => {
      notesNamingTheCheckout(place, 'keep\n@@ -1 +1,3 @@\n');
      tend(place, { 'checks/any-type.mjs': 'export {};\n', 'notes.txt': 'keep\n' });
    }),
    keptForAPath,
  );
});

test("a bed that adds a line holding the repository's path past a file's ninth line, in a hunk of ten lines or more, stays local", (t) => {
  assert.deepEqual(
    keptLocalForAPath(t, (place) => {
      const lines = Array.from({ length: 30 }, (_, index) => `line ${String(index + 1)}`);
      commit(place.bed, { 'checks/notes.txt': `${lines.join('\n')}\n` });
      const edited = lines.with(14, `built in ${realpathSync.native(place.dir)}`).with(20, 'edited');
      tend(place, { 'checks/notes.txt': `${edited.join('\n')}\n` });
    }),
    keptForAPath,
  );
});

test("a bed that adds a line starting with the repository's path stays local", (t) => {
  assert.deepEqual(
    keptLocalForAPath(t, (place) => {
      tend(place, { 'checks/notes.txt': `${realpathSync.native(place.dir)}\n` });
    }),
    keptForAPath,
  );
});

test("a bed that edits a file beside a line holding the repository's path, a line origin's main holds already, is pushed", (t) => {
  const dir = planted(t);
  const held = `built in ${realpathSync.native(dir)}\n`;
  commit(dir, { 'checks/notes.txt': `${held}old\n` });
  const remote = bareRemote(dir);
  const place = { dir, bed: bedFromMain(dir, 'any-type'), remote };
  fixtureGit(dir, ['config', 'tometo.share', 'false']);
  const tip = tend(place, { 'checks/notes.txt': `${held}new\n` });
  fixtureGit(dir, ['config', 'tometo.share', 'true']);

  const result = sync(openClone(dir), { attempts: 1 });

  assert.deepEqual([result.notes, bedRef(remote)], [[], tip]);
});

test('a bed with no line holding the home folder is pushed when the home folder is the relative path here', (t) => {
  const place = tendedWhileLocal(t);
  homeAt(t, 'here');

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([result.notes, bedRef(place.remote)], [[], place.tip]);
});

test('a bed that adds the line here is pushed when the home folder is the relative path +here, as the + before an added line is no part of it', (t) => {
  const place = tendedWhileLocal(t, { 'checks/notes.txt': 'here\n' });
  homeAt(t, '+here');

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([result.notes, bedRef(place.remote)], [[], place.tip]);
});

test("a sync reads a bed's commits, and what else holds them, without fetching what a partial clone lacks", (t) => {
  const place = tendedWhileLocal(t);
  const clone = openClone(place.dir);
  const started = startedGits(t);

  sync(clone, { attempts: 1 });

  assert.deepEqual(
    started()
      .filter(({ args }) => ['log', 'reflog', 'symbolic-ref', 'rev-list'].some((command) => args.includes(command)))
      .map(({ args, env }) => [args.find((arg) => /^[a-z][a-z-]*$/.test(arg)), env?.['GIT_NO_LAZY_FETCH']]),
    [
      ['log', '1'],
      ['symbolic-ref', '1'],
      ['reflog', '1'],
      ['log', '1'],
      ['rev-list', '1'],
    ],
  );
});

test('a bed the origin already holds is not pushed again', (t) => {
  const place = withBed(t);
  const tip = tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  const started = startedCommands(t);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([result.state, started.includes('push'), bedRef(place.remote)], ['synced', false, tip]);
});

test('a bed whose push failed is pushed by a later sync, though a sync between them found its branch past the close', (t) => {
  const place = bedPushFails(t);
  sync(openClone(place.dir), { attempts: 1 });
  originBack(place);
  commit(place.bed, { 'src/later.ts': 'export const later = 1;\n' });
  sync(openClone(place.dir), { attempts: 1 });
  fixtureGit(place.bed, ['reset', '-q', '--hard', place.tip]);

  sync(openClone(place.dir), { attempts: 1 });

  assert.equal(bedRef(place.remote), place.tip);
});

test('a sync that shares the tended closes of two classes puts both beds on the origin', (t) => {
  const place = withBed(t);
  fixtureGit(place.dir, ['config', 'tometo.share', 'false']);
  const anyType = tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  const otherBed = join(place.dir, bedFolder('other'));
  fixtureGit(place.dir, ['worktree', 'add', '-q', '-b', bedBranch('other'), otherBed, 'main']);
  const other = tend({ ...place, bed: otherBed }, { 'checks/other.mjs': 'export {};\n' }, 'src/b.ts:1', 'other');
  fixtureGit(place.dir, ['config', 'tometo.share', 'true']);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual([result.notes, bedRef(place.remote), bedRef(place.remote, 'other')], [[], anyType, other]);
});

function tendedInFirstClone(
  t: TestContext,
  files: Readonly<Record<string, string>> = {},
): {
  readonly second: string;
  readonly tip: string;
  readonly remote: string;
} {
  const { first, second, remote } = sharedPair(t);
  const added = cli(first, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x']);
  const claimed = cli(first, ['claim', '--class', 'any-type']);
  const made = runGarden(first, ['bed', '--class', 'any-type', '--base', 'main']);
  assert.deepEqual([added.status, claimed.status, made.status], [0, 0, 0], made.stderr);
  const tip = commit(join(first, bedFolder('any-type')), {
    'checks/any-type.mjs': 'export {};\n',
    ...files,
  });
  const closed = cli(first, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    `tometo/any-type@${tip.slice(0, 7)}`,
    '--check',
    'checks/any-type.mjs',
  ]);
  assert.equal(closed.stdout, 'closed 1; synced\n', closed.stderr);

  return { second, tip, remote };
}

test("a bed continued from origin's bed reads only the commits origin lacks for a path on this machine", (t) => {
  const home = 'Q:\\gardener-home';
  const { second, remote } = tendedInFirstClone(t, { 'checks/notes.txt': `built in ${home}\\src\n` });
  homeAt(t, home);
  cli(second, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:y']);
  assert.equal(cli(second, ['claim', '--class', 'any-type']).status, 0);
  assert.equal(runGarden(second, ['bed', '--class', 'any-type', '--base', 'main']).status, 0);
  const tip = commit(join(second, bedFolder('any-type')), {
    'checks/any-type.mjs': 'export const later = 1;\n',
  });

  const closed = cli(second, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    `tometo/any-type@${tip.slice(0, 7)}`,
    '--check',
    'checks/any-type.mjs',
  ]);

  assert.deepEqual([closed.stdout, closed.stderr, bedRef(remote)], ['closed 1; synced\n', '', tip]);
});

test("a class tended in one clone and claimed in another continues the same bed from the first clone's bed", (t) => {
  const { second, tip } = tendedInFirstClone(t);
  cli(second, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:y']);
  assert.equal(cli(second, ['claim', '--class', 'any-type']).status, 0);

  const made = runGarden(second, ['bed', '--class', 'any-type', '--base', 'main']);

  assert.equal(made.status, 0, made.stderr);
  assert.equal(fixtureGit(join(second, bedFolder('any-type')), ['rev-parse', 'HEAD']), tip);
});

// The second clone claims the class the first clone tended and shared.
function claimedInSecondClone(t: TestContext): { readonly second: string; readonly tip: string } {
  const { second, tip } = tendedInFirstClone(t);
  cli(second, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:y']);
  assert.equal(cli(second, ['claim', '--class', 'any-type']).status, 0);

  return { second, tip };
}

test("a bed that took another clone's commits names them again on its next run, and a bed made anew once they landed names nothing", (t) => {
  const { second, tip } = claimedInSecondClone(t);
  const bed = (): unknown => {
    const run = runGarden(second, ['bed', '--class', 'any-type', '--base', 'main']);
    assert.equal(run.status, 0, run.stderr);

    return run.summary.get('taken');
  };
  const made = bed();
  const again = bed();
  fixtureGit(second, ['merge', '-q', '--no-edit', tip]);
  fixtureGit(second, ['worktree', 'remove', '--force', join(second, bedFolder('any-type'))]);
  fixtureGit(second, ['branch', '-q', '-D', bedBranch('any-type')]);
  const anew = bed();
  const anewAgain = bed();

  assert.deepEqual([again, anew, anewAgain], [made, undefined, undefined]);
  assert.match(String(made), new RegExp(`^[0-9a-f]{40}\\.\\.${tip}$`));
});

test('a bed that took commits from another clone prints the command that clears them, naming its class', (t) => {
  const { second } = claimedInSecondClone(t);

  const { summary } = runGarden(second, ['bed', '--class', 'any-type', '--base', 'main']);

  const checkout = String(summary.get('back')).slice('cd '.length);
  const refs = 'refs/tometo-local/unreviewed/beds/any-type';
  assert.equal(
    summary.get('clear'),
    `git -C ${checkout} update-ref -d ${refs}/from && git -C ${checkout} update-ref -d ${refs}/to`,
  );
});

function guardAnswering(answer: BedGuard): { readonly asked: string[]; readonly guard: BedGuardCheck } {
  const asked: string[] = [];

  return {
    asked,
    guard: (originUrl, bedClass) => {
      asked.push(`${bedClass} ${originUrl}`);

      return answer;
    },
  };
}

test("a bed whose host guards origin's shared bed takes its commits as trusted, recording none", (t) => {
  const { second } = tendedInFirstClone(t);
  const { asked, guard } = guardAnswering('guarded');
  sync(openClone(second), { attempts: 1, guard });
  cli(second, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:y']);
  assert.equal(cli(second, ['claim', '--class', 'any-type']).status, 0);

  const made = makeBed(gitTop(second), 'any-type', 'main');

  assert.deepEqual(
    [made.taken, made.trusted, asked, fixtureGit(second, ['for-each-ref', 'refs/tometo-local/unreviewed'])],
    [undefined, true, [`any-type ${fixtureGit(second, ['remote', 'get-url', 'origin'])}`], ''],
  );
});

test("a bed whose host leaves origin's shared bed open records the commits it takes", (t) => {
  const { second } = tendedInFirstClone(t);
  sync(openClone(second), { attempts: 1, guard: guardAnswering('open').guard });
  cli(second, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:y']);
  assert.equal(cli(second, ['claim', '--class', 'any-type']).status, 0);

  const made = makeBed(gitTop(second), 'any-type', 'main');

  assert.deepEqual([made.trusted, typeof made.taken], [undefined, 'string']);
});

test('a sync asks the host about a shared bed once for each tip it fetches', (t) => {
  const { second } = tendedInFirstClone(t);
  const { asked, guard } = guardAnswering('open');

  sync(openClone(second), { attempts: 1, guard });
  sync(openClone(second), { attempts: 1, guard });

  assert.equal(asked.length, 1);
});

test('a bed is not trusted when origin returns to a tip its host guarded once the host has left the shared bed open', (t) => {
  const { second, remote, tip } = tendedInFirstClone(t);
  const answers: BedGuard[] = ['guarded', 'open', 'open'];
  const guard: BedGuardCheck = () => answers.shift() ?? 'open';
  sync(openClone(second), { attempts: 1, guard });
  fixtureGit(remote, ['update-ref', 'refs/heads/tometo/beds/any-type', fixtureGit(remote, ['rev-parse', 'main'])]);
  sync(openClone(second), { attempts: 1, guard });
  fixtureGit(remote, ['update-ref', 'refs/heads/tometo/beds/any-type', tip]);
  sync(openClone(second), { attempts: 1, guard });
  cli(second, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:y']);
  assert.equal(cli(second, ['claim', '--class', 'any-type']).status, 0);

  const made = makeBed(gitTop(second), 'any-type', 'main');

  assert.deepEqual([answers, made.trusted, typeof made.taken], [[], undefined, 'string']);
});

test("a sync asks the host once about another class's shared bed beside a bed it already asked about", (t) => {
  const { second, remote, tip } = tendedInFirstClone(t);
  const { asked, guard } = guardAnswering('open');
  sync(openClone(second), { attempts: 1, guard });
  fixtureGit(remote, ['update-ref', 'refs/heads/tometo/beds/other', tip]);

  sync(openClone(second), { attempts: 1, guard });
  sync(openClone(second), { attempts: 1, guard });

  assert.deepEqual(
    asked.map((line) => line.split(' ')[0]),
    ['any-type', 'other'],
  );
});

test('a sync asks the host again about a shared bed origin deleted and then shared anew at the same tip', (t) => {
  const { second, remote, tip } = tendedInFirstClone(t);
  const { asked, guard } = guardAnswering('open');
  sync(openClone(second), { attempts: 1, guard });
  fixtureGit(remote, ['update-ref', '-d', 'refs/heads/tometo/beds/any-type']);
  sync(openClone(second), { attempts: 1, guard });
  fixtureGit(remote, ['update-ref', 'refs/heads/tometo/beds/any-type', tip]);

  sync(openClone(second), { attempts: 1, guard });

  assert.equal(asked.length, 2);
});

test('a shared bed origin replaced with a branch that names no class is not asked about, and the sync still syncs', (t) => {
  const { second, remote, tip } = tendedInFirstClone(t);
  const { asked, guard } = guardAnswering('open');
  sync(openClone(second), { attempts: 1, guard });
  fixtureGit(remote, ['update-ref', '-d', 'refs/heads/tometo/beds/any-type']);
  fixtureGit(remote, ['update-ref', 'refs/heads/tometo/beds/any-type/x', tip]);

  const result = sync(openClone(second), { attempts: 1, guard });

  assert.deepEqual([result.state, asked.length], ['synced', 1]);
});

test('a garden that does not share asks no host about a shared bed', (t) => {
  const { second } = tendedInFirstClone(t);
  fixtureGit(second, ['config', 'tometo.share', 'false']);
  const { asked, guard } = guardAnswering('guarded');

  sync(openClone(second), { attempts: 1, guard });

  assert.deepEqual(asked, []);
});

test('a bed still names the commits it took before its host guarded origin, and stays untrusted', (t) => {
  const { second } = claimedInSecondClone(t);
  const before = runGarden(second, ['bed', '--class', 'any-type', '--base', 'main']).summary.get('taken');
  fixtureGit(second, ['update-ref', guardedBedRef('any-type'), fetchedBedRef('any-type')]);

  const made = makeBed(gitTop(second), 'any-type', 'main');

  assert.deepEqual([made.taken, made.trusted], [before, undefined]);
});

test("a regrown weed in a second clone reads not on the base from the first clone's shared bed", (t) => {
  const { second, tip } = tendedInFirstClone(t);
  assert.equal(runGarden(second, ['open']).status, 0);
  writeCensus(second, fixtureGit(second, ['rev-parse', 'main']));

  const back = cli(second, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:y']);

  assert.match(
    back.stdout,
    new RegExp(
      `^regrown \\S+ after tometo/any-type@${tip.slice(0, 7)} \\(check: checks/any-type\\.mjs not on the base\\)\\n$`,
    ),
  );
});

test("a bed that does not descend from the origin's bed is left out and named, and the log is still synced", (t) => {
  const place = withBed(t);
  const shared = tend(place, { 'checks/any-type.mjs': 'export {};\n' });
  sync(openClone(place.dir), { attempts: 1 });
  fixtureGit(place.bed, ['reset', '-q', '--hard', 'HEAD~1']);
  const rewritten = tend(place, { 'checks/any-type.mjs': 'export const other = 1;\n' }, 'src/b.ts:1');
  assert.notEqual(rewritten, shared);

  const result = sync(openClone(place.dir), { attempts: 1 });

  assert.deepEqual(
    [result.state, result.notes, bedRef(place.remote)],
    ['synced', ["any-type: tometo/tend/any-type does not descend from origin's bed"], shared],
  );
});
