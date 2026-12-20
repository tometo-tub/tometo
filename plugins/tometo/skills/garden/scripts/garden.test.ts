import assert from 'node:assert/strict';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { bedsNotes, resolveBase } from './garden.ts';
import { readStrategyVariable } from './store-git-objects.ts';
import { logRef } from './store-log.ts';
import { censusRef, pendingCensusRef, writePendingCensus } from './store-census.ts';
import type { BaseFacts } from './garden.ts';
import { commit, fixtureGit, repo, startedCommands, startedGits } from './test-repo.ts';
import {
  bareRemote,
  configEnv,
  pendCensus,
  planted,
  sharedPair,
  writeCensus,
  writeCensusText,
  runGarden,
  runGardenProcess,
} from './test-garden.ts';
import { cli } from './test-weeds.ts';

// A repository with branches feature/x and main, a hosted origin with no default, nothing recorded and nothing
// asked for.
function facts(known: Partial<BaseFacts>): BaseFacts {
  return {
    base: undefined,
    censusRev: undefined,
    originHead: undefined,
    originIsLocal: false,
    branches: ['feature/x', 'main'],
    originBranchNames: [],
    ...known,
  };
}

test('with nothing recorded and no remote default, the base is main, not another branch', () => {
  assert.equal(resolveBase(facts({})), 'main');
});

test('a repository with master and no main uses master', () => {
  assert.equal(resolveBase(facts({ branches: ['feature/x', 'master'] })), 'master');
});

test('an explicit base wins over every other source', () => {
  assert.equal(
    resolveBase(
      facts({
        base: 'develop',
        censusRev: 'release',
        originHead: 'trunk',
        branches: ['develop', 'feature/x', 'main', 'release', 'trunk'],
      }),
    ),
    'develop',
  );
});

test('without an explicit base, the base the last census recorded wins', () => {
  assert.equal(
    resolveBase(
      facts({ censusRev: 'release', originHead: 'trunk', branches: ['feature/x', 'main', 'release', 'trunk'] }),
    ),
    'release',
  );
});

test("the base a census recorded is read as origin/<name> in a clone with only origin's branch of that name", () => {
  assert.equal(
    resolveBase(facts({ censusRev: 'main', branches: ['feature/x'], originBranchNames: ['main'] })),
    'origin/main',
  );
});

test('a base the last census recorded that names no branch here, such as HEAD, is passed over', () => {
  assert.equal(resolveBase(facts({ censusRev: 'HEAD', originHead: 'trunk', branches: ['main', 'trunk'] })), 'trunk');
});

test('with no census yet, the remote default branch is the base', () => {
  assert.equal(resolveBase(facts({ originHead: 'trunk', branches: ['feature/x', 'main', 'trunk'] })), 'trunk');
});

test('a remote default from a local source, which is only what the source had checked out, is passed over', () => {
  assert.equal(
    resolveBase(
      facts({ originHead: 'milestone-3', originIsLocal: true, branches: ['feature/x', 'main', 'milestone-3'] }),
    ),
    'main',
  );
});

test('a branch only origin has is read as origin/<name>', () => {
  assert.equal(resolveBase(facts({ branches: ['feature/x'], originBranchNames: ['main'] })), 'origin/main');
  assert.equal(resolveBase(facts({ branches: ['feature/x'], originBranchNames: ['master'] })), 'origin/master');
});

test('open without a base reports main while a feature branch is checked out', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  fixtureGit(dir, ['switch', '-q', '-c', 'feature/x']);

  const result = runGarden(dir, ['open']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.summary.get('base'), 'main');
});

test('open in a clone of a hosted repository reports its default branch while a feature branch is checked out', (t) => {
  const source = repo(t);
  commit(source, { 'src/a.ts': 'export const a = 1;\n' });
  fixtureGit(source, ['switch', '-q', '-c', 'trunk']);
  const clone = join(dirname(source), 'clone');
  fixtureGit(dirname(source), ['clone', '-q', source, clone]);
  fixtureGit(clone, ['remote', 'set-url', 'origin', 'https://example.invalid/repo.git']);
  fixtureGit(clone, ['config', 'user.name', 'test']);
  fixtureGit(clone, ['config', 'user.email', 'test@example.com']);
  fixtureGit(clone, ['switch', '-q', '-c', 'feature/x']);

  const result = runGarden(clone, ['open']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.summary.get('base'), 'trunk');
});

test('open in a clone whose origin/HEAD names a commit, not a branch, falls back to main', (t) => {
  const source = repo(t);
  const head = commit(source, { 'src/a.ts': 'export const a = 1;\n' });
  const clone = join(dirname(source), 'clone');
  fixtureGit(dirname(source), ['clone', '-q', source, clone]);
  fixtureGit(clone, ['remote', 'set-url', 'origin', 'https://example.invalid/repo.git']);
  fixtureGit(clone, ['update-ref', '--no-deref', 'refs/remotes/origin/HEAD', head]);
  fixtureGit(clone, ['config', 'user.name', 'test']);
  fixtureGit(clone, ['config', 'user.email', 'test@example.com']);

  const result = runGarden(clone, ['open']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.summary.get('base'), 'main');
});

test('open without a base reports the base the last census recorded', (t) => {
  const dir = planted(t);
  fixtureGit(dir, ['branch', 'release']);
  fixtureGit(dir, ['switch', '-q', '-c', 'feature/x']);
  writeCensus(dir, 'a'.repeat(40), 'release');

  const result = runGarden(dir, ['open']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.summary.get('base'), 'release');
});

test('open without a base reports the base of the census its sync just fetched from origin', (t) => {
  const { first, second } = sharedPair(t);
  fixtureGit(first, ['branch', 'release']);
  fixtureGit(first, ['push', '-q', 'origin', 'release']);
  writeCensus(first, fixtureGit(first, ['rev-parse', 'release']), 'release');
  assert.equal(runGarden(first, ['sync']).summary.get('shared'), 'synced');
  fixtureGit(second, ['fetch', '-q', 'origin']);

  const result = runGarden(second, ['open']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.summary.get('base'), 'origin/release');
});

test('open plants the garden log, holding only its format file', (t) => {
  const dir = planted(t);

  assert.deepEqual(
    [fixtureGit(dir, ['ls-tree', '-r', '--name-only', logRef]), fixtureGit(dir, ['show', `${logRef}:garden.json`])],
    ['garden.json', '{"format":1}'],
  );
});

test('open gives a new clone a writer id of its own, which a second open keeps', (t) => {
  const dir = planted(t);
  const writer = fixtureGit(dir, ['config', 'tometo.writer']);
  const other = repo(t);
  commit(other, { 'src/a.ts': 'export const a = 1;\n' });
  runGarden(other, ['open', '--base', 'main']);

  runGarden(dir, ['open', '--base', 'main']);

  assert.match(writer, /^[0-9a-f-]{36}$/);
  assert.equal(fixtureGit(dir, ['config', 'tometo.writer']), writer);
  assert.notEqual(fixtureGit(other, ['config', 'tometo.writer']), writer);
});

test('open plants the garden log in a garden planted before it held one', (t) => {
  const dir = planted(t);
  fixtureGit(dir, ['update-ref', '-d', logRef]);

  const result = runGarden(dir, ['open', '--base', 'main']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fixtureGit(dir, ['show', `${logRef}:garden.json`]), '{"format":1}');
});

test('open gives a writer id to a clone whose log has lost it, and keeps the log', (t) => {
  const dir = planted(t);
  const log = fixtureGit(dir, ['rev-parse', logRef]);
  fixtureGit(dir, ['config', '--unset', 'tometo.writer']);

  const result = runGarden(dir, ['open', '--base', 'main']);

  assert.equal(result.status, 0, result.stderr);
  assert.match(fixtureGit(dir, ['config', 'tometo.writer']), /^[0-9a-f-]{36}$/);
  assert.equal(fixtureGit(dir, ['rev-parse', logRef]), log);
});

test("open leaves the repository's branches, HEAD, index and files as they were", (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 2;\n');
  const before = [
    fixtureGit(dir, ['for-each-ref', 'refs/heads', 'refs/tags']),
    fixtureGit(dir, ['rev-parse', 'HEAD']),
    fixtureGit(dir, ['status', '--porcelain']),
  ];

  const result = runGarden(dir, ['open', '--base', 'main']);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    [
      fixtureGit(dir, ['for-each-ref', 'refs/heads', 'refs/tags']),
      fixtureGit(dir, ['rev-parse', 'HEAD']),
      fixtureGit(dir, ['status', '--porcelain']),
    ],
    before,
  );
});

test('open on a repository whose config git cannot read exits 2 with the error git gives', (t) => {
  const dir = planted(t);
  appendFileSync(join(dir, '.git', 'config'), '[core\n');

  const result = runGarden(dir, ['open', '--base', 'main']);

  assert.deepEqual(
    [result.status, /fatal: bad config line \d+ in file /.test(result.stderr)],
    [2, true],
    result.stderr,
  );
});

test('open plants the garden in a repository with no user.email, as the garden commits name their own author', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  fixtureGit(dir, ['config', 'user.email', '']);

  const result = runGarden(dir, ['open']);

  assert.deepEqual([result.status, result.summary.get('created')], [0, true], result.stderr);
});

test('open in a repository with no origin reports the garden as local', (t) => {
  const dir = planted(t);

  const result = runGarden(dir, ['open', '--base', 'main']);

  assert.deepEqual([result.status, result.summary.get('shared')], [0, 'local'], result.stderr);
});

test('open to an origin it cannot reach prints offline with what git said', (t) => {
  const dir = planted(t);
  fixtureGit(dir, ['remote', 'add', 'origin', join(dirname(dir), 'missing.git')]);

  const result = runGarden(dir, ['open', '--base', 'main']);

  assert.deepEqual([result.status, result.summary.get('shared')], [0, 'offline'], result.stderr);
  assert.match(
    String(result.summary.get('reason')),
    /^fatal: '.*missing\.git' does not appear to be a git repository$/,
  );
});

test('open pushes the events a run appended but never shared, as after a crash before its sync', (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x']);
  assert.equal(runGarden(dir, ['sync']).summary.get('shared'), 'synced');
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:x']);

  const result = runGarden(dir, ['open', '--base', 'main']);

  assert.deepEqual(
    [result.summary.get('shared'), fixtureGit(remote, ['rev-parse', logRef])],
    ['synced', fixtureGit(dir, ['rev-parse', logRef])],
  );
});

test('a garden planted in a clone of depth 1 fetches and pushes the garden log', (t) => {
  const source = repo(t);
  commit(source, { 'src/a.ts': 'export const a = 1;\n' });
  commit(source, { 'src/b.ts': 'export const b = 1;\n' });
  const remote = join(dirname(source), 'remote.git');
  fixtureGit(dirname(source), ['clone', '-q', '--bare', source, remote]);
  const clone = join(dirname(source), 'clone');
  fixtureGit(dirname(source), ['clone', '-q', '--depth', '1', `file://${remote.replaceAll('\\', '/')}`, clone]);
  fixtureGit(clone, ['config', 'user.name', 'test']);
  fixtureGit(clone, ['config', 'user.email', 'test@example.com']);
  assert.equal(runGarden(clone, ['open']).summary.get('shared'), 'synced');
  cli(clone, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:x']);

  const result = runGarden(clone, ['sync']);

  assert.deepEqual(
    [result.summary.get('shared'), result.summary.get('events'), fixtureGit(remote, ['rev-parse', logRef])],
    ['synced', 1, fixtureGit(clone, ['rev-parse', logRef])],
  );
});

test('open names a shared census that is not a census, leaves it out, and still exits 0', (t) => {
  const dir = planted(t);
  const remote = bareRemote(dir);
  writePendingCensus({ path: dir }, 'bad', '{"rev":"main"}\n');
  fixtureGit(dir, ['push', '-q', remote, `${pendingCensusRef('bad')}:${censusRef}`]);
  fixtureGit(dir, ['update-ref', '-d', pendingCensusRef('bad')]);

  const result = runGarden(dir, ['open', '--base', 'main']);

  assert.deepEqual([result.status, /refs\/tometo\/census on origin is not a census/.test(result.stderr)], [0, true]);
});

test('a mistyped flag is a usage error, not ignored', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });

  const result = runGarden(dir, ['open', '--bsae', 'release']);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /--bsae/);
});

test('an unknown command is a usage error and plants no garden', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });

  const result = runGarden(dir, ['opne']);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage/);
  assert.equal(fixtureGit(dir, ['for-each-ref', 'refs/tometo']), '');
});

test('an argument the command does not take is a usage error, not ignored', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });

  const branchWithoutFlag = runGarden(dir, ['open', 'develop']);
  const messageOnOpen = runGarden(dir, ['open', '--message', 'garden: watch']);
  const plantedAnyway = fixtureGit(dir, ['for-each-ref', 'refs/tometo']) !== '';
  const opened = runGarden(dir, ['open', '--base', 'main']);
  assert.equal(opened.status, 0, opened.stderr);
  const baseOnSync = runGarden(dir, ['sync', '--census', 'a'.repeat(40), '--base', 'main']);

  assert.deepEqual([branchWithoutFlag.status, messageOnOpen.status, baseOnSync.status], [2, 2, 2]);
  assert.match(branchWithoutFlag.stderr, /usage/);
  assert.equal(plantedAnyway, false);
});

test('--class belongs to bed alone, and --message to no command', (t) => {
  const dir = planted(t);

  const classOnOpen = runGarden(dir, ['open', '--class', 'any-type', '--base', 'main']);
  const classOnSync = runGarden(dir, ['sync', '--census', 'a'.repeat(40), '--class', 'any-type']);
  const messageOnBed = runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main', '--message', 'garden: watch']);

  assert.deepEqual([classOnOpen.status, classOnSync.status, messageOnBed.status], [2, 2, 2]);
  assert.equal(fixtureGit(dir, ['branch', '--list', 'tometo/*']), '');
});

test('--census and --seeded belong to sync alone', (t) => {
  const dir = planted(t);
  const sha = 'a'.repeat(40);

  const statuses = [
    runGarden(dir, ['open', '--base', 'main', '--census', sha]),
    runGarden(dir, ['open', '--base', 'main', '--seeded']),
    runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main', '--census', sha]),
    runGarden(dir, ['bed', '--class', 'any-type', '--base', 'main', '--seeded']),
  ].map(({ status }) => status);

  assert.deepEqual(statuses, [2, 2, 2, 2]);
});

test('bed without --class or without --base is a usage error, not an open', (t) => {
  const dir = planted(t);

  const withoutBase = runGarden(dir, ['bed', '--class', 'any-type']);
  const withoutClass = runGarden(dir, ['bed', '--base', 'main']);

  assert.deepEqual([withoutBase.status, withoutClass.status], [2, 2]);
  assert.match(withoutClass.stderr, /usage/);
  assert.equal(fixtureGit(dir, ['branch', '--list', 'tometo/*']), '');
});

test('open in a clone with no local main reports origin/main', (t) => {
  const source = repo(t);
  commit(source, { 'src/a.ts': 'export const a = 1;\n' });
  fixtureGit(source, ['switch', '-q', '-c', 'milestone/M1']);
  const clone = join(dirname(source), 'clone');
  fixtureGit(dirname(source), ['clone', '-q', source, clone]);
  fixtureGit(clone, ['config', 'user.name', 'test']);
  fixtureGit(clone, ['config', 'user.email', 'test@example.com']);

  const result = runGarden(clone, ['open']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.summary.get('base'), 'origin/main');
});

test('open in a clone of a file: URL passes over the branch the source had checked out', (t) => {
  const source = repo(t);
  commit(source, { 'src/a.ts': 'export const a = 1;\n' });
  fixtureGit(source, ['switch', '-q', '-c', 'milestone/M1']);
  const clone = join(dirname(source), 'clone');
  fixtureGit(dirname(source), ['clone', '-q', `file://${source.replaceAll('\\', '/')}`, clone]);
  fixtureGit(clone, ['config', 'user.name', 'test']);
  fixtureGit(clone, ['config', 'user.email', 'test@example.com']);

  const result = runGarden(clone, ['open']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.summary.get('base'), 'origin/main');
});

test('open in a repository with master and a branch features/main uses master, not an origin/main', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  fixtureGit(dir, ['branch', '-q', '-m', 'master']);
  fixtureGit(dir, ['branch', '-q', 'features/main']);

  const result = runGarden(dir, ['open']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.summary.get('base'), 'master');
});

for (const strategy of ['spawn', 'reader']) {
  test(`open on a planted garden reads the base without reading the repository config first, reading through ${strategy}`, (t) => {
    const dir = planted(t);
    const started = startedCommands(t);

    const result = runGarden(dir, ['open', '--base', 'main'], { ...process.env, [readStrategyVariable]: strategy });

    assert.equal(result.status, 0, result.stderr);
    const baseRead = started.indexOf('for-each-ref');
    const configRead = started.indexOf('config');
    assert.ok(baseRead !== -1 && (configRead === -1 || baseRead < configRead), started.join(' '));
  });
}

test('open in a clone takes --base HEAD as the commit checked out, not origin/HEAD', (t) => {
  const source = repo(t);
  commit(source, { 'src/a.ts': 'export const a = 1;\n' });
  const clone = join(dirname(source), 'clone');
  fixtureGit(dirname(source), ['clone', '-q', source, clone]);
  fixtureGit(clone, ['config', 'user.name', 'test']);
  fixtureGit(clone, ['config', 'user.email', 'test@example.com']);

  const result = runGarden(clone, ['open', '--base', 'HEAD']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.summary.get('base'), 'HEAD');
});

test('open with a base that names no branch is an error that names it', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });

  const result = runGarden(dir, ['open', '--base', 'relase']);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /relase/);
});

test('open refuses a base whose name the agent could not pass to a shell as it is', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  fixtureGit(dir, ['branch', 'x$(id)']);

  const result = runGarden(dir, ['open', '--base', 'x$(id)']);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /x\$\(id\)/);
  assert.equal(fixtureGit(dir, ['for-each-ref', 'refs/tometo']), '');
});

test('open refuses a base whose first character a shell would expand', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  fixtureGit(dir, ['branch', '$HOME']);

  const result = runGarden(dir, ['open', '--base', '$HOME']);

  assert.equal(result.status, 2);
  assert.match(result.stderr, /\$HOME has characters a shell would expand/);
  assert.equal(fixtureGit(dir, ['for-each-ref', 'refs/tometo']), '');
});

for (const [from, worktreeOf] of [
  ['a bed', (dir: string): string => join(dir, '.claude', 'worktrees', 'tometo-any-type')],
  ['a linked worktree', (dir: string): string => join(dirname(dir), 'agent-x')],
] as const) {
  test(`open from ${from} uses the garden of the main checkout`, (t) => {
    const dir = planted(t);
    const worktree = worktreeOf(dir);
    fixtureGit(dir, ['worktree', 'add', '-q', '--detach', worktree, 'main']);

    const result = runGarden(worktree, ['open', '--base', 'main']);

    assert.equal(result.status, 0, result.stderr);
    const reported = result.summary.get('checkout');
    assert.ok(typeof reported === 'string');
    assert.equal(realpathSync.native(reported), realpathSync.native(dir));
  });
}

test('open reports the garden seeded once sync --census --seeded has run, and not before', (t) => {
  const dir = planted(t);
  const before = runGarden(dir, ['open', '--base', 'main']);
  const recorded = runGarden(dir, ['sync', '--census', pendCensus(dir).sha, '--seeded']);
  assert.equal(recorded.status, 0, recorded.stderr);

  const after = runGarden(dir, ['open', '--base', 'main']);

  assert.deepEqual([before.summary.get('seeded'), after.summary.get('seeded')], [false, true]);
});

test('a census that is not a census does not stop open, which takes the base it would take with none', (t) => {
  const dir = planted(t);
  writeCensusText(dir, '{"rev":');

  const recorded = runGarden(dir, ['open']);

  assert.deepEqual([recorded.status, recorded.summary.get('base')], [0, 'main']);
});

test('git commands of the garden run none of the user hooks and sign nothing, whatever the user set globally', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  const hooks = join(dirname(dir), 'hooks');
  const ran = join(dirname(dir), 'hooks-ran.log');
  mkdirSync(hooks);
  const commitHooks = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'];

  for (const hook of [...commitHooks, 'post-checkout', 'reference-transaction', 'post-index-change']) {
    const body = `#!/bin/sh\necho ${hook} >> "${ran.replaceAll('\\', '/')}"\nexit 1\n`;
    writeFileSync(join(hooks, hook), body, { mode: 0o755 });
  }

  const env = configEnv([
    ['core.hooksPath', hooks],
    ['commit.gpgsign', 'true'],
    ['gpg.program', join(dirname(dir), 'no-gpg')],
  ]);

  const opened = runGarden(dir, ['open', '--base', 'main'], env);
  assert.equal(opened.status, 0, opened.stderr);
  const recorded = runGarden(dir, ['sync', '--census', pendCensus(dir).sha], env);

  assert.equal(recorded.status, 0, recorded.stderr);
  assert.equal(existsSync(ran) ? readFileSync(ran, 'utf8') : '', '');
});

test('git commands of the garden run none of the hooks the user set up by name in their git config', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  const ran = join(dirname(dir), 'hooks-ran.log').replaceAll('\\', '/');
  const events = ['pre-commit', 'commit-msg', 'post-commit', 'post-checkout', 'post-index-change'];
  const settings = events.flatMap((event): [string, string][] => [
    [`hook.user-${event}.event`, event],
    [`hook.user-${event}.command`, `echo ${event} >> "${ran}"`],
  ]);
  const env = configEnv(settings);

  const opened = runGarden(dir, ['open', '--base', 'main'], env);
  assert.equal(opened.status, 0, opened.stderr);
  const recorded = runGarden(dir, ['sync', '--census', pendCensus(dir).sha], env);
  assert.equal(recorded.status, 0, recorded.stderr);
  cli(dir, ['add', '--class', 'probe', '--where', 'src/a.ts:1', '--source', 'census:probe'], env);
  cli(dir, ['claim', '--class', 'probe'], env);
  const bed = runGarden(dir, ['bed', '--class', 'probe', '--base', 'main'], env);

  assert.equal(bed.status, 0, bed.stderr);
  assert.equal(existsSync(ran) ? readFileSync(ran, 'utf8') : '', '');
});

for (const [holds, name] of [
  ['an equals sign', 'a=b'],
  ['a line separator', `line${String.fromCodePoint(0x2028)}sep`],
  ['nothing at all', ''],
] as const) {
  test(`git commands of the garden run no hook set up by name whose name holds ${holds}`, (t) => {
    const dir = repo(t);
    commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
    const ran = join(dirname(dir), 'hooks-ran.log').replaceAll('\\', '/');
    const env = configEnv([
      [`hook.${name}.event`, 'pre-commit'],
      [`hook.${name}.command`, `echo ran >> "${ran}"`],
    ]);

    const opened = runGarden(dir, ['open', '--base', 'main'], env);
    assert.equal(opened.status, 0, opened.stderr);
    const recorded = runGarden(dir, ['sync', '--census', pendCensus(dir).sha], env);

    assert.equal(recorded.status, 0, recorded.stderr);
    assert.equal(existsSync(ran) ? readFileSync(ran, 'utf8') : '', '');
  });
}

test('open without git on the PATH is an error that names git, not a crash', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  const empty = join(dirname(dir), 'empty');
  mkdirSync(empty);
  const otherVariables = Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH');

  const result = runGardenProcess(dir, ['open', '--base', 'main'], {
    ...Object.fromEntries(otherVariables),
    PATH: empty,
  });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /^garden: git /);
});

test('open run with GIT_DIR set, as from a git hook, plants the garden and leaves the checkout on its branch', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });

  const result = runGarden(dir, ['open', '--base', 'main'], { ...process.env, GIT_DIR: join(dir, '.git') });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fixtureGit(dir, ['branch', '--show-current']), 'main');
  assert.equal(fixtureGit(dir, ['show', `${logRef}:garden.json`]), '{"format":1}');
});

test('open reads the identity from the repository even with GIT_CONFIG naming another config file', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  const other = join(dirname(dir), 'other.gitconfig');
  writeFileSync(other, '[user]\n');

  const result = runGarden(dir, ['open', '--base', 'main'], { ...process.env, GIT_CONFIG: other });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(other, 'utf8'), '[user]\n');
});

test('open in a checkout whose git folder lives elsewhere plants the garden in that git folder', (t) => {
  const parent = dirname(repo(t));
  const checkout = join(parent, 'separate');
  fixtureGit(parent, ['init', '-q', '-b', 'main', '--separate-git-dir', join(parent, 'separate.git'), checkout]);
  fixtureGit(checkout, ['config', 'user.email', 'test@example.com']);
  fixtureGit(checkout, ['config', 'user.name', 'test']);
  commit(checkout, { 'src/a.ts': 'export const a = 1;\n' });

  const result = runGarden(checkout, ['open', '--base', 'main']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fixtureGit(join(parent, 'separate.git'), ['show', `${logRef}:garden.json`]), '{"format":1}');
});

test('open on an existing garden plants nothing new', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  const first = runGarden(dir, ['open', '--base', 'main']);
  assert.equal(first.status, 0, first.stderr);
  const log = fixtureGit(dir, ['rev-parse', logRef]);
  commit(dir, { 'src/b.ts': 'export const b = 2;\n' });

  const second = runGarden(dir, ['open', '--base', 'main']);

  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual([second.summary.get('created'), fixtureGit(dir, ['rev-parse', logRef])], [false, log]);
});

test('open plants the garden in the repository itself and reports the main checkout as its checkout', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });

  const result = runGarden(dir, ['open', '--base', 'main']);

  assert.equal(result.status, 0, result.stderr);
  const reported = result.summary.get('checkout');
  assert.ok(typeof reported === 'string');
  assert.equal(realpathSync.native(reported), realpathSync.native(dir));
  assert.deepEqual(
    [result.summary.get('created'), result.summary.get('seeded'), result.summary.get('base')],
    [true, false, 'main'],
  );
  assert.equal(existsSync(join(dirname(dir), 'repo.garden')), false);
});

test('open hides the beds from git status with a line in info/exclude, written once', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  const exclude = join(dir, '.git', 'info', 'exclude');
  writeFileSync(exclude, '*.log');

  runGarden(dir, ['open', '--base', 'main']);
  runGarden(dir, ['open', '--base', 'main']);
  mkdirSync(join(dir, '.claude', 'worktrees', 'tometo-any-type'), { recursive: true });
  writeFileSync(join(dir, '.claude', 'worktrees', 'tometo-any-type', 'x.ts'), '');

  assert.deepEqual(
    [readFileSync(exclude, 'utf8'), fixtureGit(dir, ['status', '--porcelain'])],
    ['*.log\n/.claude/worktrees/\n', ''],
  );
});

test('open on a planted garden writes no garden log', (t) => {
  const dir = planted(t);
  const started = startedGits(t);

  const opened = runGarden(dir, ['open', '--base', 'main']);

  assert.deepEqual(
    [opened.status, started().filter(({ args }) => args.includes('fast-import')).length],
    [0, 0],
    opened.stderr,
  );
});

test('open puts the exclude line right after an exclude file that ends its last line', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  const exclude = join(dir, '.git', 'info', 'exclude');
  writeFileSync(exclude, '# kept\n*.log\n');

  runGarden(dir, ['open', '--base', 'main']);

  assert.equal(readFileSync(exclude, 'utf8'), '# kept\n*.log\n/.claude/worktrees/\n');
});

test('open writes an exclude file holding only its line when the repository has none', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  const exclude = join(dir, '.git', 'info', 'exclude');
  rmSync(exclude, { force: true });

  runGarden(dir, ['open', '--base', 'main']);

  assert.equal(readFileSync(exclude, 'utf8'), '/.claude/worktrees/\n');
});

test("open adds no exclude line when the repository's own ignore rules already hide the beds", (t) => {
  const dir = repo(t);
  commit(dir, { '.gitignore': '.claude/worktrees/\n' });
  const exclude = join(dir, '.git', 'info', 'exclude');
  const before = existsSync(exclude) ? readFileSync(exclude, 'utf8') : undefined;

  runGarden(dir, ['open', '--base', 'main']);

  assert.equal(existsSync(exclude) ? readFileSync(exclude, 'utf8') : undefined, before);
});

test("open writes the exclude line once when the repository's .gitignore lets the beds back in", (t) => {
  const dir = repo(t);
  commit(dir, { '.gitignore': '!/.claude/worktrees/\n' });
  const exclude = join(dir, '.git', 'info', 'exclude');
  writeFileSync(exclude, '');

  runGarden(dir, ['open', '--base', 'main']);
  runGarden(dir, ['open', '--base', 'main']);

  assert.equal(readFileSync(exclude, 'utf8'), '/.claude/worktrees/\n');
});

test("open says on every run that the repository's .gitignore lets the beds back in", (t) => {
  const dir = repo(t);
  commit(dir, { '.gitignore': '!/.claude/worktrees/\n' });

  const opened = [runGarden(dir, ['open', '--base', 'main']), runGarden(dir, ['open', '--base', 'main'])];

  assert.deepEqual(
    opened.map(({ stderr }) => stderr.includes(`garden: ${bedsNotes.letBackIn}\n`)),
    [true, true],
  );
});

test('open says to add the beds folder to .gitignore when only info/exclude hides it from git', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });

  const opened = [runGarden(dir, ['open', '--base', 'main']), runGarden(dir, ['open', '--base', 'main'])];

  assert.deepEqual(
    opened.map(({ stderr }) => /add \/\.claude\/worktrees\/ to \.gitignore/.test(stderr)),
    [true, true],
  );
});

test('open in a repository whose .claude folder is a link writes no exclude line, as git lists nothing past a link', (t) => {
  const dir = repo(t);
  commit(dir, { 'src/a.ts': 'export const a = 1;\n' });
  const target = join(dirname(dir), 'claude-elsewhere');
  mkdirSync(target);
  symlinkSync(target, join(dir, '.claude'), 'dir');
  const exclude = join(dir, '.git', 'info', 'exclude');
  writeFileSync(exclude, '');

  const opened = runGarden(dir, ['open', '--base', 'main']);

  assert.deepEqual([opened.status, readFileSync(exclude, 'utf8'), opened.stderr], [0, '', '']);
});

test("open says nothing of .gitignore when the repository's root .gitignore hides the beds", (t) => {
  const dir = repo(t);
  commit(dir, { '.gitignore': '.claude/worktrees\n' });

  const opened = runGarden(dir, ['open', '--base', 'main']);

  assert.equal(opened.stderr, '');
});

test('open still says to add the beds folder to the root .gitignore when only a nested one hides it', (t) => {
  const dir = repo(t);
  commit(dir, { '.claude/.gitignore': 'worktrees/\n' });

  const opened = runGarden(dir, ['open', '--base', 'main']);

  assert.match(opened.stderr, /add \/\.claude\/worktrees\/ to \.gitignore/);
});
