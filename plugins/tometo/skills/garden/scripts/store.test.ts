import assert from 'node:assert/strict';
import childProcess, { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { deflateSync } from 'node:zlib';
import { eventPath, weedId } from './log.ts';
import { isRecord } from './log-fields.ts';
import type { EventDraft } from './log.ts';
import {
  catFileBatch,
  configValue,
  gitAsync,
  gitEnv,
  inRun,
  isAncestor,
  moveRefIfStill,
  namedHooksOff,
  runGit,
  runGitAsync,
  treeEntries,
} from './store-git.ts';
import { readStrategyVariable } from './store-git-objects.ts';
import { append, logRef, machinePathTest, openClone, plantWriter, readLog, startLog } from './store-log.ts';
import { commit, git, now, repo, scriptProcess, startedCommands } from './test-repo.ts';
import { configEnv, planted } from './test-garden.ts';
import { writeEntriesToLogByHand, writeToLogByHand } from './test-log.ts';
import { cli, cliProcess, homeAt, script, tempAt } from './test-weeds.ts';

async function exitOf(cwd: string, args: readonly string[]): Promise<number | null> {
  return (await scriptProcess(script, cwd, args)).status;
}

function addDraft(index: number, note = ''): EventDraft {
  const where = `src/${String(index)}.ts:1`;

  return {
    op: 'add',
    id: weedId('any-type', where, 'census:x'),
    class: 'any-type',
    where,
    source: 'census:x',
    note,
    layer: null,
    sawCloses: [],
    sawTend: null,
  };
}

test('weeds added by several processes at once all land in the log', async (t) => {
  const dir = planted(t);
  const wheres = Array.from({ length: 6 }, (_, index) => `src/${String(index)}.ts:1`);

  const codes = await Promise.all(
    wheres.map((where) => exitOf(dir, ['add', '--class', 'any-type', '--where', where, '--source', 'census:x'])),
  );

  assert.deepEqual(
    [
      codes,
      cli(dir, ['list'])
        .stdout.trimEnd()
        .split('\n')
        .map((line) => line.split(' ')[2])
        .sort(),
    ],
    [wheres.map(() => 0), wheres.toSorted()],
  );
});

test('a log holding more than 1 MiB of events still reads', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  const note = 'x'.repeat(200 * 1024);
  append(clone, () => ({ drafts: Array.from({ length: 6 }, (_, index) => addDraft(index, note)) }), now);

  assert.equal(readLog(clone).events.length, 6);
});

test("an async git read gives git's trimmed output and exit code, fails with the command and git's reason, and fails in a missing folder", async (t) => {
  const dir = repo(t);
  const env = inRun(process.env, () => gitEnv(dir));

  const results = await Promise.all([
    gitAsync(dir, ['rev-parse', '--is-inside-work-tree'], env),
    runGitAsync(dir, ['cat-file', '-e', 'no-such-object'], env).then(({ code, stdout }) => [code, stdout]),
    gitAsync(dir, ['cat-file', '-e', 'no-such-object'], env).catch((error: unknown) =>
      error instanceof Error ? error.message : String(error),
    ),
  ]);

  assert.deepEqual(results.slice(0, 2), ['true', [128, '']]);
  assert.match(results[2], /^git cat-file -e no-such-object: fatal: \S[^\n]*$/);
  await assert.rejects(runGitAsync(join(dir, 'missing'), ['status'], env), { code: 'ENOENT' });
});

test('a submodule entry in the log is skipped and named, and the events beside it still read', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  append(clone, () => ({ drafts: [addDraft(1)] }), now);
  writeEntriesToLogByHand(dir, [`160000 ${'1'.repeat(40)}\tevents/50/sub`]);
  const replica = readLog(clone);

  assert.deepEqual(
    [replica.events.length, replica.skipped],
    [1, [{ path: 'events/50/sub', why: 'a commit, not a file' }]],
  );
});

test('an event file whose object the repository does not hold is skipped and named, and the events beside it still read', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  append(clone, () => ({ drafts: [addDraft(1)] }), now);
  writeEntriesToLogByHand(dir, [`100644 ${'1'.repeat(40)}\tevents/50/absent.json`]);
  const replica = readLog(clone);

  assert.deepEqual(
    [replica.events.length, replica.skipped],
    [1, [{ path: 'events/50/absent.json', why: 'missing from the repository' }]],
  );
});

test('an append to a log naming an event file the repository does not hold lands, and keeps naming that file', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  writeEntriesToLogByHand(dir, [`100644 ${'1'.repeat(40)}\tevents/50/absent.json`]);

  append(clone, () => ({ drafts: [addDraft(1)] }), now);
  const replica = readLog(clone);

  assert.deepEqual(
    [replica.events.length, replica.skipped],
    [1, [{ path: 'events/50/absent.json', why: 'missing from the repository' }]],
  );
});

test('an event file git cannot read stops the read with the error git gives', (t) => {
  const dir = planted(t);
  const text = '{}';
  writeToLogByHand(dir, 'events/50/broken.json', text);
  const oid = createHash('sha1')
    .update(`blob ${String(text.length)}\0${text}`)
    .digest('hex');
  const object = join(dir, '.git', 'objects', oid.slice(0, 2), oid.slice(2));
  chmodSync(object, 0o644);
  writeFileSync(object, deflateSync(`bogus ${String(text.length)}\0${text}`));

  assert.throws(() => readLog(openClone(dir)), { message: /^git cat-file --batch: fatal: invalid object type$/ });
});

test('an event whose clock is past the events the log holds is skipped and named, so an append still lands', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  const uuid = '0f3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6';
  const top = { ...addDraft(1), uuid, clock: Number.MAX_SAFE_INTEGER, at: now.toISOString() };
  writeToLogByHand(dir, eventPath(uuid), JSON.stringify(top));

  append(clone, () => ({ drafts: [addDraft(2)] }), now);
  const replica = readLog(clone);

  assert.deepEqual(
    [replica.events.map(({ clock }) => clock), replica.skipped],
    [[1], [{ path: eventPath(uuid), why: 'clock 9007199254740991 is past the 2 events the log holds' }]],
  );
});

test('an append of an event its own reader would skip is refused with the reason, and writes nothing', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  const tip = git(dir, ['rev-parse', logRef]);

  assert.throws(() => append(clone, () => ({ drafts: [{ ...addDraft(1), layer: 7 }] }), now), {
    message: 'an event to append would be skipped by every reader: layer is not a whole number from 1 to 6',
  });
  assert.equal(git(dir, ['rev-parse', logRef]), tip);
});

test("an append of an event whose note holds the checkout's path is refused, naming the note, and writes nothing", (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  const tip = git(dir, ['rev-parse', logRef]);

  assert.throws(() => append(clone, () => ({ drafts: [addDraft(1, `copied from ${clone.path}`)] }), now), {
    message:
      'the note holds a path on this machine; the queue is shared with the repository, so write paths repository-relative',
  });
  assert.equal(git(dir, ['rev-parse', logRef]), tip);
});

// The machine path test of a checkout, with the home folder on drive Q: so no answer depends on the real one.
function machinePathTestOf(t: TestContext, checkout = 'Q:\\work\\repo'): (text: string) => boolean {
  homeAt(t, 'Q:\\Users\\gardener');

  return machinePathTest({ path: checkout });
}

test("a text that names a folder inside the checkout's holds a path on this machine", (t) => {
  const holdsMachinePath = machinePathTestOf(t);

  assert.equal(holdsMachinePath('generated into Q:\\work\\repo\\src'), true);
});

test("a text that names a folder whose name only starts as the checkout's holds no path on this machine", (t) => {
  const holdsMachinePath = machinePathTestOf(t);

  assert.equal(holdsMachinePath('see Q:\\work\\repository'), false);
});

test("a text that writes the checkout's drive as Git Bash, WSL or Cygwin does holds a path on this machine", (t) => {
  const holdsMachinePath = machinePathTestOf(t);

  assert.deepEqual(
    ['/q/work/repo', '/mnt/q/work/repo', '/cygdrive/q/work/repo'].map((path) => holdsMachinePath(`built in ${path}`)),
    [true, true, true],
  );
});

test("a repository path that spells the checkout's folders after its drive letter holds no path on this machine", (t) => {
  const holdsMachinePath = machinePathTestOf(t);

  assert.equal(holdsMachinePath('mirrors q/work/repo/a.ts'), false);
});

test("a text that writes the checkout's path with its backslashes escaped, as JSON does, holds a path on this machine", (t) => {
  const holdsMachinePath = machinePathTestOf(t);

  assert.equal(holdsMachinePath('{ "root": "Q:\\\\work\\\\repo\\\\src" }'), true);
});

test('a text that names a checkout given with a slash at its end, without that slash, holds a path on this machine', (t) => {
  const holdsMachinePath = machinePathTestOf(t, 'Q:\\work\\repo\\');

  assert.equal(holdsMachinePath('copied from Q:\\work\\repo'), true);
});

test("a home folder at a drive's root and a checkout at the file system's root make no text hold a path on this machine", (t) => {
  homeAt(t, 'Q:\\');
  const holdsMachinePath = machinePathTest({ path: '/' });

  assert.equal(holdsMachinePath('the Q: drive, or /'), false);
});

test('a checkout under a folder whose name ends in a letter and a colon is not read as a drive, so that letter as a folder holds no path on this machine', (t) => {
  const holdsMachinePath = machinePathTestOf(t, '/srv/abc:/repo');

  assert.equal(holdsMachinePath('copied from /srv/ab/c/repo/src'), false);
});

test('a path that does not stand alone where a text first holds it is looked for again from the next character', (t) => {
  const holdsMachinePath = machinePathTestOf(t, '~');

  assert.equal(holdsMachinePath('a~~'), true);
});

test('a text that names a temp folder shared by every user, as /tmp is, holds no path on this machine', (t) => {
  tempAt(t, '/tmp');
  const holdsMachinePath = machinePathTestOf(t);

  assert.equal(holdsMachinePath('writes a fixed /tmp/cache file'), false);
});

test('a text that names a temp folder made inside /tmp holds a path on this machine, as only /tmp itself is shared', (t) => {
  tempAt(t, '/tmp/run-1');
  const holdsMachinePath = machinePathTestOf(t);

  assert.equal(holdsMachinePath('writes /tmp/run-1/cache.json'), true);
});

test("a text that names a per-user temp folder, as macOS's /var/folders one is, holds a path on this machine", (t) => {
  tempAt(t, '/var/folders/k5/r4xq9z0d1n7b2c3/T');
  const holdsMachinePath = machinePathTestOf(t);

  assert.equal(holdsMachinePath('fails writing /var/folders/k5/r4xq9z0d1n7b2c3/T/cache.json'), true);
});

test("a text that names a folder in a temp folder carrying the home folder's name holds a path on this machine", (t) => {
  tempAt(t, 'Q:\\scratch\\gardener\\tmp');
  const holdsMachinePath = machinePathTestOf(t);

  assert.equal(holdsMachinePath('logged to Q:\\scratch\\gardener\\tmp\\run-1\\out.log'), true);
});

test('a text that names a folder of the home folder in the short form the temp folder starts with holds a path on this machine', (t) => {
  tempAt(t, 'Q:\\Users\\GARDEN~1\\AppData\\Local\\Temp');
  const holdsMachinePath = machinePathTestOf(t);

  assert.equal(holdsMachinePath('see Q:\\Users\\GARDEN~1\\Desktop\\notes.txt'), true);
});

test('a temp folder below an AppData\\Local\\Temp folder keeps that part, so a text that names its path without it holds no path on this machine', (t) => {
  tempAt(t, 'Q:\\scratch\\AppData\\Local\\Temp\\run');
  const holdsMachinePath = machinePathTestOf(t);

  assert.deepEqual(
    [holdsMachinePath('see Q:\\scratch\\run\\notes.txt'), holdsMachinePath('see Q:\\scratchrun\\notes.txt')],
    [false, false],
  );
});

test('a recursive tree listing as every git version prints it reads as each entry type, object and path', () => {
  const listed = `160000 commit ${'1'.repeat(40)}\tevents/50/sub\u0000100644 blob ${'2'.repeat(40)}\tevents/ab/a b.json\u0000`;

  assert.deepEqual(treeEntries(listed), [
    { type: 'commit', oid: '1'.repeat(40), path: 'events/50/sub' },
    { type: 'blob', oid: '2'.repeat(40), path: 'events/ab/a b.json' },
  ]);
});

function moveLog(dir: string): string {
  const tip = git(dir, ['rev-parse', logRef]);
  const moved = git(dir, ['commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'moved']);
  git(dir, ['update-ref', logRef, moved]);

  return moved;
}

test('an append whose log another writer moves after the read plans again on the moved log', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  const plannedOn: string[] = [];
  let moved = '';

  append(
    clone,
    (replica) => {
      plannedOn.push(replica.tip);

      if (plannedOn.length === 1) {
        moved = moveLog(dir);
      }

      return { drafts: [addDraft(1)] };
    },
    now,
  );

  assert.deepEqual(
    [plannedOn.length, plannedOn[1], git(dir, ['rev-parse', `${logRef}^`]), readLog(clone).events.length],
    [2, moved, moved, 1],
  );
});

test('an append whose log moves after each of its tries gives up after that many plans and says the log kept moving', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  let plans = 0;

  assert.throws(
    () =>
      append(
        clone,
        () => {
          plans += 1;

          if (plans <= 4) {
            moveLog(dir);
          }

          return { drafts: [addDraft(1)] };
        },
        now,
        3,
      ),
    { message: 'refs/tometo/log kept moving; 3 tries to append failed' },
  );
  assert.equal(plans, 3);
});

test('an append given fewer than one try still gives up after its first plan when the log moves', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  let plans = 0;

  assert.throws(
    () =>
      append(
        clone,
        () => {
          plans += 1;

          if (plans <= 2) {
            moveLog(dir);
          }

          return { drafts: [addDraft(1)] };
        },
        now,
        0,
      ),
    { message: 'refs/tometo/log kept moving; 0 tries to append failed' },
  );
  assert.equal(plans, 1);
});

test('an append whose ref stays locked while the log has not moved throws git message after one plan', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  writeFileSync(join(dir, '.git', 'refs', 'tometo', 'log.lock'), '');
  let plans = 0;

  assert.throws(
    () =>
      append(
        clone,
        () => {
          plans += 1;

          return { drafts: [addDraft(1)] };
        },
        now,
      ),
    { message: /^git fast-import refs\/tometo\/log: .*cannot lock ref 'refs\/tometo\/log'[\s\S]*\S$/ },
  );
  assert.equal(plans, 1);
});

test('an append whose plan adds no events returns that plan and leaves the log where it was', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  const tip = git(dir, ['rev-parse', logRef]);

  assert.deepEqual(
    [append(clone, () => ({ drafts: [], said: 'kept' }), now), git(dir, ['rev-parse', logRef])],
    [{ drafts: [], said: 'kept' }, tip],
  );
});

test('an event file that does not parse is skipped with its reason, and the events beside it still read', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  append(clone, () => ({ drafts: [addDraft(1)] }), now);
  writeToLogByHand(dir, 'events/50/broken.json', '{"uuid":');
  const replica = readLog(clone);

  assert.deepEqual([replica.events.length, replica.skipped], [1, [{ path: 'events/50/broken.json', why: 'not JSON' }]]);
});

test('an append waits for a ref lock another writer releases within a second, and lands', async (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  const lock = join(dir, '.git', 'refs', 'tometo', 'log.lock');
  const holdMs = 1000;
  let released: Promise<unknown> = Promise.resolve();
  let plannedAt = 0;

  append(
    clone,
    () => {
      writeFileSync(lock, '');
      plannedAt = Date.now();
      const releaser = spawn(
        process.execPath,
        ['-e', `setTimeout(() => require("node:fs").rmSync(process.env.LOCK), ${String(holdMs)})`],
        { env: { ...process.env, LOCK: lock }, stdio: 'ignore' },
      );
      released = new Promise((resolve) => releaser.on('close', resolve));

      return { drafts: [addDraft(1)] };
    },
    now,
  );
  const waited = Date.now() - plannedAt;
  await released;

  assert.deepEqual([waited >= holdMs, readLog(clone).events.length], [true, 1]);
});

test('a repository without a writer id is refused with a message that names what is missing and the fix', (t) => {
  const dir = planted(t);
  git(dir, ['config', '--unset', 'tometo.writer']);

  assert.throws(() => openClone(dir), /^Error: no writer id \(tometo\.writer\) at .+repo; run garden\.ts open first$/);
});

test('a log whose garden.json is not JSON is refused, naming the file', (t) => {
  const dir = planted(t);
  writeToLogByHand(dir, 'garden.json', '{"format":');

  assert.throws(() => readLog(openClone(dir)), { message: 'refs/tometo/log:garden.json is not JSON' });
});

test('a log without its garden.json is refused, saying the file is missing', (t) => {
  const dir = planted(t);
  writeEntriesToLogByHand(dir, [`0 ${'0'.repeat(40)}\tgarden.json`]);

  assert.throws(() => readLog(openClone(dir)), { message: 'refs/tometo/log has no garden.json' });
});

test('a log whose garden.json names no format from 1 up is refused as damaged, not as too new', (t) => {
  const dir = planted(t);
  const clone = openClone(dir);
  const refusal = (text: string): unknown => {
    writeToLogByHand(dir, 'garden.json', text);

    try {
      readLog(clone);
    } catch (error: unknown) {
      return error instanceof Error ? error.message : error;
    }

    return undefined;
  };

  assert.deepEqual(
    [refusal('{}'), refusal('{"format":0}'), refusal('{"format":"1"}'), refusal('{"format":1.5}')],
    [
      'refs/tometo/log:garden.json names no log format',
      'refs/tometo/log:garden.json names no log format',
      'refs/tometo/log:garden.json names no log format',
      'refs/tometo/log:garden.json names no log format',
    ],
  );
});

test('the hooks turned off are those the config names, by their whole name, and no other key', (t) => {
  const dir = repo(t);
  git(dir, ['config', 'hook.team.lint.event', 'pre-commit']);
  git(dir, ['config', 'hook.team.lint.command', 'npm run lint']);
  git(dir, ['config', 'alias.hook.x.command', 'log']);
  git(dir, ['config', 'hook.other.commandeer', 'x']);

  assert.deepEqual(namedHooksOff(dir), ['--config-env=hook.team.lint.enabled=_TOMETO_INTERNAL_HOOK_OFF']);
});

test('an add that writes the log runs none of the user hooks, set in a hooks folder or by name', (t) => {
  const dir = planted(t);
  const hooks = join(dirname(dir), 'hooks');
  const ran = join(dirname(dir), 'hooks-ran.log').replaceAll('\\', '/');
  const events = ['reference-transaction', 'post-index-change'];
  mkdirSync(hooks);

  for (const event of events) {
    writeFileSync(join(hooks, event), `#!/bin/sh\necho ${event} >> "${ran}"\nexit 1\n`, { mode: 0o755 });
  }

  const env = configEnv([
    ['core.hooksPath', hooks],
    ...events.flatMap((event): [string, string][] => [
      [`hook.user-${event}.event`, event],
      [`hook.user-${event}.command`, `echo ${event} by name >> "${ran}"`],
    ]),
  ]);

  const added = cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x'], env);

  assert.deepEqual([added.status, existsSync(ran) ? readFileSync(ran, 'utf8') : ''], [0, '']);
});

test('a hook set up by name with no value after its command key is turned off too', (t) => {
  const dir = repo(t);
  appendFileSync(join(dir, '.git', 'config'), '[hook "bare"]\n\tcommand\n');

  assert.deepEqual(namedHooksOff(dir), ['--config-env=hook.bare.enabled=_TOMETO_INTERNAL_HOOK_OFF']);
});

test('a repository whose config git cannot read is refused with the error git gives, not as one without a writer', (t) => {
  const dir = planted(t);
  appendFileSync(join(dir, '.git', 'config'), '[core\n');

  assert.throws(() => openClone(dir), { message: /^git rev-parse .*: fatal: bad config line \d+ in file .*$/ });
});

test('an add run with GIT_DIR naming another repository lands in the garden log and leaves that repository alone', (t) => {
  const dir = planted(t);
  const other = repo(t);

  const added = cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x'], {
    ...process.env,
    GIT_DIR: join(other, '.git'),
  });

  assert.deepEqual(
    [added.status, readLog(openClone(dir)).events.length, git(other, ['for-each-ref', 'refs/tometo'])],
    [0, 1, ''],
  );
  assert.equal(git(dir, ['rev-parse', '--verify', logRef]).length, 40);
});

test('tometo.name and tometo.email passed in GIT_CONFIG_COUNT sign the commit that adds an event', (t) => {
  const dir = planted(t);

  cli(
    dir,
    ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x'],
    configEnv([
      ['tometo.name', 'Probe'],
      ['tometo.email', 'probe@example.com'],
    ]),
  );

  assert.equal(
    git(dir, ['log', '-1', '--format=%an <%ae>|%cn <%ce>', logRef]),
    'Probe <probe@example.com>|Probe <probe@example.com>',
  );
});

test('a repository opened from a linked worktree is the one the main checkout opens', (t) => {
  const dir = planted(t);
  const worktree = join(dirname(dir), 'agent-x');
  git(dir, ['worktree', 'add', '-q', '-b', 'agent-x', worktree]);

  assert.deepEqual(openClone(worktree), openClone(dir));
});

test("a repository's writer is the id its config holds, with nothing around it", (t) => {
  const dir = planted(t);

  assert.match(openClone(dir).writer, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
});

test('a repository opened outside a repository is refused with the git command and what git said', (t) => {
  const outside = mkdtempSync(join(tmpdir(), 'garden-outside-'));
  t.after(() => {
    rmSync(outside, { recursive: true, force: true });
  });

  assert.throws(() => openClone(outside), {
    message:
      /^git rev-parse --path-format=absolute --absolute-git-dir --git-common-dir --show-toplevel: fatal: not a git repository .*\.git$/,
  });
});

test('a repository opened from a folder that does not exist is refused, saying git could not start', (t) => {
  const dir = planted(t);

  assert.throws(() => openClone(join(dir, 'missing')), { message: /^git could not start: spawnSync git ENOENT$/ });
});

test('planting a writer id on a repository that has one keeps its writer id', (t) => {
  const dir = planted(t);
  const before = git(dir, ['config', 'tometo.writer']);

  plantWriter(dir);

  assert.equal(git(dir, ['config', 'tometo.writer']), before);
});

test('a writer id planted during a command is the one that command reads back', (t) => {
  const dir = planted(t);
  git(dir, ['config', '--unset', 'tometo.writer']);

  const read = inRun(process.env, () => {
    plantWriter(dir);

    return configValue(dir, 'tometo.writer');
  });

  assert.equal(read, git(dir, ['config', 'tometo.writer']));
});

test('a planted log holds format 1 in garden.json, in a commit named garden: log', (t) => {
  const dir = planted(t);

  assert.deepEqual(
    [git(dir, ['show', `${logRef}:garden.json`]), git(dir, ['log', '-1', '--format=%s', logRef])],
    ['{"format":1}', 'garden: log'],
  );
});

test('an add leaves no scratch folder in the temp directory', (t) => {
  const dir = planted(t);
  const temp = mkdtempSync(join(tmpdir(), 'garden-temp-'));
  t.after(() => {
    rmSync(temp, { recursive: true, force: true });
  });

  const added = cliProcess(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x'], {
    ...process.env,
    TEMP: temp,
    TMP: temp,
    TMPDIR: temp,
  });

  assert.deepEqual([added.status, readdirSync(temp)], [0, []]);
});

test('a command run inside another leaves the outer one its own environment when it returns', (t) => {
  const dir = repo(t);

  const names = inRun(configEnv([['user.name', 'Outer']]), () => {
    const inner = inRun(configEnv([['user.name', 'Inner']]), () => configValue(dir, 'user.name'));

    return [inner, configValue(dir, 'user.name')];
  });

  assert.deepEqual(names, ['Inner', 'Outer']);
});

test('a setting with a subsection is read whatever the case of its section and name, and only by its own subsection', (t) => {
  const dir = repo(t);
  git(dir, ['config', 'garden.Main.note', 'kept']);

  assert.deepEqual([configValue(dir, 'GARDEN.Main.NOTE'), configValue(dir, 'garden.main.note')], ['kept', undefined]);
});

test('a command that throws leaves the process environment to the calls after it', (t) => {
  const dir = repo(t);
  const failing = (): never => {
    configValue(dir, 'user.name');
    throw new Error('stopped');
  };

  assert.throws(() => inRun(configEnv([['user.name', 'Inside']]), failing), /stopped/);
  assert.equal(configValue(dir, 'user.name'), git(dir, ['config', 'user.name']));
});

test('tometo.name without tometo.email leaves the commit to tometo with no address', (t) => {
  const dir = planted(t);

  cli(
    dir,
    ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x'],
    configEnv([['tometo.name', 'Probe']]),
  );

  assert.equal(identityOfLog(dir), 'tometo <>|tometo <>');
});

test('tometo.email without tometo.name leaves the commit to tometo with no address', (t) => {
  const dir = planted(t);

  cli(
    dir,
    ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x'],
    configEnv([['tometo.email', 'probe@example.com']]),
  );

  assert.equal(identityOfLog(dir), 'tometo <>|tometo <>');
});

test('tometo.name and tometo.email passed in GIT_CONFIG_PARAMETERS sign the commit that adds an event', (t) => {
  const dir = planted(t);

  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x'], {
    ...process.env,
    GIT_CONFIG_PARAMETERS: "'tometo.name'='Probe' 'tometo.email'='probe@example.com'",
  });

  assert.equal(identityOfLog(dir), 'Probe <probe@example.com>|Probe <probe@example.com>');
});

test('a tometo.name holding a line break is refused, naming the setting, and writes nothing', (t) => {
  const dir = planted(t);
  const tip = git(dir, ['rev-parse', logRef]);

  assert.throws(
    () => {
      appendIn(
        dir,
        configEnv([
          ['tometo.name', 'Probe\nM 100644 inline garden.json'],
          ['tometo.email', 'probe@example.com'],
        ]),
      );
    },
    { message: 'tometo.name holds a line break, < or >, which a commit cannot name; change it' },
  );
  assert.equal(git(dir, ['rev-parse', logRef]), tip);
});

test('a tometo.email holding > is refused, naming the setting', (t) => {
  const dir = planted(t);

  assert.throws(
    () => {
      appendIn(
        dir,
        configEnv([
          ['tometo.name', 'Probe'],
          ['tometo.email', 'probe@example.com> x'],
        ]),
      );
    },
    { message: 'tometo.email holds a line break, < or >, which a commit cannot name; change it' },
  );
});

test('a tometo.name holding < is refused, naming the setting', (t) => {
  const dir = planted(t);

  assert.throws(
    () => {
      appendIn(
        dir,
        configEnv([
          ['tometo.name', 'Ann <QA'],
          ['tometo.email', 'probe@example.com'],
        ]),
      );
    },
    { message: 'tometo.name holds a line break, < or >, which a commit cannot name; change it' },
  );
});

function identityOfLog(dir: string): string {
  return git(dir, ['log', '-1', '--format=%an <%ae>|%cn <%ce>', logRef]);
}

test('an append commits as tometo with no address, whatever user.name and user.email say', (t) => {
  const dir = planted(t);

  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x']);

  assert.equal(identityOfLog(dir), 'tometo <>|tometo <>');
});

function appendIn(dir: string, env: NodeJS.ProcessEnv): void {
  inRun({ ...process.env, ...env }, () => {
    append(openClone(dir), () => ({ drafts: [addDraft(1)] }), now);
  });
}

function assertDatedNowInUtc(dir: string, env: NodeJS.ProcessEnv): void {
  const before = Math.floor(Date.now() / 1000);

  appendIn(dir, env);
  const after = Math.ceil(Date.now() / 1000);
  const [authorTime = '', committerTime = '', authorZone, committerZone] = git(dir, [
    'log',
    '-1',
    '--format=%at %ct %ad %cd',
    '--date=format:%z',
    logRef,
  ]).split(' ');
  const isNow = (time: string): boolean => before <= Number(time) && Number(time) <= after;

  assert.deepEqual(
    [isNow(authorTime), isNow(committerTime), authorZone, committerZone],
    [true, true, '+0000', '+0000'],
  );
}

test('an append run with author and committer dates in the env is dated now in UTC, so no offset reaches a shared commit', (t) => {
  const dir = planted(t);

  assertDatedNowInUtc(dir, {
    GIT_AUTHOR_DATE: 'Thu, 07 Apr 2005 22:13:13 +0200',
    GIT_COMMITTER_DATE: '1700000000 +0100',
  });
});

test("an append with no date in the env is dated now in UTC, not in the machine's offset", (t) => {
  const dir = planted(t);

  assertDatedNowInUtc(dir, { TZ: 'EST5' });
});

test('an append starts git only to read the log and to write it, as the open read the settings for who signs it', (t) => {
  const dir = planted(t);
  // A run reads the settings once, as the scripts' runs do; spawned reads are counted on every platform.
  const started = inRun({ ...process.env, [readStrategyVariable]: 'spawn' }, () => {
    const clone = openClone(dir);
    const counted = startedCommands(t);
    append(clone, () => ({ drafts: [addDraft(1)] }), now);

    return counted;
  });

  assert.deepEqual(started, ['rev-parse', 'ls-tree', 'cat-file', 'fast-import']);
});

test('a start of the log that another writer beat keeps the log that writer started', (t) => {
  const dir = planted(t);
  const tip = git(dir, ['rev-parse', logRef]);

  startLog({ path: dir });

  assert.equal(git(dir, ['rev-parse', logRef]), tip);
});

test("a start of the log that fails while there is still no log throws git's message", (t) => {
  const dir = planted(t);
  git(dir, ['update-ref', '-d', logRef]);
  writeFileSync(join(dir, '.git', 'refs', 'tometo', 'log.lock'), '');

  assert.throws(
    () => {
      startLog({ path: dir });
    },
    { message: /^git fast-import refs\/tometo\/log: .*cannot lock ref 'refs\/tometo\/log'/s },
  );
});

test('openClone refuses a repository whose garden log is gone, before anything reads it', (t) => {
  const dir = planted(t);
  git(dir, ['update-ref', '-d', logRef]);

  assert.throws(() => openClone(dir), { message: /^no garden in .*repo; run garden\.ts open first$/ });
});

test('a repository whose garden log is gone is refused, naming the repository and the fix', (t) => {
  const dir = planted(t);
  git(dir, ['update-ref', '-d', logRef]);

  assert.throws(() => readLog(openClone(dir)), {
    message: /^no garden in .*repo; run garden\.ts open first$/,
  });
});

test('a log in a newer format than this version reads is refused, saying to update tometo', (t) => {
  const dir = planted(t);
  writeToLogByHand(dir, 'garden.json', '{"format":2}');

  assert.throws(() => readLog(openClone(dir)), {
    message: 'refs/tometo/log is in format 2, which this version cannot read; update tometo',
  });
});

test('a git that cannot start is named without its arguments, so a token in an origin URL stays out of the message', (t) => {
  const dir = planted(t);
  const empty = mkdtempSync(join(tmpdir(), 'no-git-'));
  t.after(() => {
    rmSync(empty, { recursive: true, force: true });
  });

  assert.throws(
    () =>
      runGit(dir, ['fetch', '--end-of-options', 'https://gardener:s3cret@example.com/r.git'], {
        env: { PATH: empty, Path: empty },
      }),
    { message: /^git could not start: spawnSync git ENOENT$/ },
  );
});

test("an ancestry question about a commit git does not know is an error with git's reason, not a no", (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });

  assert.throws(() => isAncestor(dir, 'f'.repeat(40), 'HEAD'), {
    message: new RegExp(`^git merge-base --is-ancestor ${'f'.repeat(40)} HEAD: fatal: .*${'f'.repeat(40)}`),
  });
});

test('a move of the log that another writer deleted first is lost to that writer, not an error', (t) => {
  const dir = planted(t);
  const tip = git(dir, ['rev-parse', logRef]);
  git(dir, ['update-ref', '-d', logRef]);

  assert.equal(moveRefIfStill(dir, logRef, tip, tip), false);
});

test('a move of the log that another writer made to the same commit first counts as moved', (t) => {
  const dir = planted(t);
  const tip = git(dir, ['rev-parse', logRef]);
  const next = git(dir, ['commit-tree', `${tip}^{tree}`, '-p', tip, '-m', 'next']);
  git(dir, ['update-ref', logRef, next]);

  assert.equal(moveRefIfStill(dir, logRef, next, tip), true);
});

test('a batch read whose output ends before an object is refused, not read as missing', (t) => {
  const dir = planted(t);
  const { spawnSync } = childProcess;
  const spawned = t.mock.method(childProcess, 'spawnSync', (...args: readonly unknown[]): unknown => {
    const result: unknown = Reflect.apply(spawnSync, childProcess, args);

    return isRecord(result) && Buffer.isBuffer(result['stdout']) ? { ...result, stdout: Buffer.alloc(0) } : result;
  });
  syncBuiltinESMExports();
  t.after(() => {
    spawned.mock.restore();
    syncBuiltinESMExports();
  });

  assert.throws(() => catFileBatch(dir, [`${logRef}:garden.json`], (name) => name), {
    message: `git cat-file --batch: the output ends before the object of ${logRef}:garden.json`,
  });
});

test('a batch read of a missing object whose name holds a space reads it as missing and the next object as its own', (t) => {
  const dir = planted(t);

  const read = catFileBatch(dir, [`${logRef}:no such file.json`, `${logRef}:garden.json`], (name) => name);

  assert.deepEqual(
    read.map(([, object]) => object),
    [{ kind: 'missing' }, { kind: 'blob', text: JSON.stringify({ format: 1 }) }],
  );
});

test('an event file whose object is not a file is refused, naming the type git read for it', (t) => {
  const dir = planted(t);
  const tree = git(dir, ['rev-parse', `${logRef}^{tree}`]);
  writeEntriesToLogByHand(dir, [`100644 ${tree}\tevents/50/tree.json`]);

  assert.throws(() => readLog(openClone(dir)), {
    message: `the log's events/50/tree.json names ${tree}, a tree, not a file`,
  });
});
