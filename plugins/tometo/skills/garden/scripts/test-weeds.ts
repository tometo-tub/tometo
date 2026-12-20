import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { bedBranch, bedBy, bedFolder } from './garden-names.ts';
import { weedId } from './log.ts';
import type { AddInput } from './log.ts';
import { openClone } from './store-log.ts';
import { logFiles, writeToLogByHand } from './test-log.ts';
import { capturingIo, commit, fixtureGit, now, scriptRun } from './test-repo.ts';
import type { ScriptRun } from './test-repo.ts';
import { censusText, planted, writeCensus, writeCensusText } from './test-garden.ts';
import { run } from './weeds.ts';
import type { SyncSeams } from './store-sync.ts';

export const script = join(import.meta.dirname, 'weeds.ts');

export function cli(cwd: string, args: readonly string[], env = process.env, at?: Date): ScriptRun {
  return cliWith(cwd, args, {}, env, at ?? new Date());
}

// The place of each weed list prints for the garden in dir, sorted.
export function wheres(dir: string): readonly string[] {
  return cli(dir, ['list'])
    .stdout.trimEnd()
    .split('\n')
    .map((line) => line.split(' ')[2] ?? '')
    .sort();
}

// The claim tests that pass sync seams plan against the fixed now.
export function cliWith(
  cwd: string,
  args: readonly string[],
  seams: SyncSeams,
  env = process.env,
  at = now,
): ScriptRun {
  const captured = capturingIo(cwd, env);
  const status = run(args, captured.io, at, seams);

  return { status, stdout: captured.stdout(), stderr: captured.stderr() };
}

/** A setup run of weeds.ts, which must exit 0. */
export function cliChecked(cwd: string, args: readonly string[], env = process.env): ScriptRun {
  const ran = cli(cwd, args, env);
  assert.equal(ran.status, 0, `${args[0] ?? ''}: ${ran.stderr}`);

  return ran;
}

/** The weed that comes back after a tended close of any-type: src/b.ts:1, added by commit ccc3333. */
export function comeBack(cwd: string, extra: readonly string[] = [], env = process.env): ScriptRun {
  return cliChecked(
    cwd,
    ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'commit:ccc3333', ...extra],
    env,
  );
}

/** What weeds add prints for the weed that came back after the close the bed at `tip` tended, naming `check`. */
export function regrownLine(tip: string, check: string, label = ''): string {
  return `regrown ${weedId('any-type', 'src/b.ts:1', 'commit:ccc3333')} after tometo/any-type@${tip} (check: ${check}${label})\n`;
}

export function addWeed(dir: string, where: string, weedClass = 'any-type'): string {
  const added = cli(dir, ['add', '--class', weedClass, '--where', where, '--source', 'census:x']);
  assert.equal(added.status, 0, added.stderr);

  return weedId(weedClass, where, 'census:x');
}

/** Adds an any-type weed at src/a.ts:1 and claims the class; both must exit 0. */
export function claimAnyType(dir: string): void {
  addWeed(dir, 'src/a.ts:1');
  const claimed = cli(dir, ['claim', '--class', 'any-type']);
  assert.equal(claimed.status, 0, claimed.stderr);
}

/** The values of a hollow-assertion add at src/a.spec.ts:3, with any of them replaced. */
export function addInput(overrides: Partial<AddInput> = {}): AddInput {
  return {
    class: 'hollow-assertion',
    where: 'src/a.spec.ts:3',
    source: 'census:hollow-assertion',
    note: 'assert.ok(true)',
    layer: 2,
    ...overrides,
  };
}

// close-class acts only under the repository's own claim of the class.
export function closeUnderClaim(dir: string, args: readonly string[]): ScriptRun {
  const claimed = cli(dir, ['claim', '--class', args[args.indexOf('--class') + 1] ?? '']);
  assert.equal(claimed.status, 0, claimed.stdout);

  return cli(dir, args);
}

export function cliProcess(cwd: string, args: readonly string[], env = process.env): ScriptRun {
  return scriptRun(script, cwd, args, env);
}

export function eslintConfig(files: string, rules: string): string {
  return `export default [\n  {\n    files: ${files},\n    rules: ${rules},\n  },\n];\n`;
}

// A garden whose census lists `any-type` hits in src/a.ts, so `[any-type] src/a.ts` is a line of its seed list.
export function seedListed(t: TestContext): string {
  const dir = planted(t);
  writeCensusText(dir, censusText('a'.repeat(40), { hits: { 'any-type': ['src/a.ts:1: const a: any = 1;'] } }));

  return dir;
}

/** The token `weeds lines --class <weedClass>` prints, which a decline of a pattern class takes as --read. */
export function readToken(dir: string, weedClass: string, census: readonly string[] = []): string {
  const token = /read \S+ (?<token>[0-9a-f]{12})\n$/.exec(cli(dir, ['lines', '--class', weedClass, ...census]).stdout)
    ?.groups?.['token'];
  assert.ok(token !== undefined, `weeds lines --class ${weedClass} printed no token`);

  return token;
}

// A bed made by hand: a worktree of the repository on tometo/tend/<class> at its main.
export function bedFromMain(garden: string, weedClass: string): string {
  const bed = join(garden, bedFolder(weedClass));
  fixtureGit(garden, ['worktree', 'add', '-q', '-b', bedBranch(weedClass), bed, 'main']);

  return bed;
}

// A bed of the class that commits `check` on the checkout's main, named as --tended takes it.
export function tendedBy(dir: string, weedClass: string, check: Readonly<Record<string, string>>): string {
  const tip = commit(bedFromMain(openClone(dir).path, weedClass), check);

  return bedBy(weedClass, tip.slice(0, 7));
}

export function tendedBed(
  t: TestContext,
  check: Readonly<Record<string, string>>,
  checks: readonly string[] = [Object.keys(check)[0] ?? ''],
  before: Readonly<Record<string, string>> = {},
): { readonly dir: string; readonly bed: string; readonly tip: string } {
  const checkFlags = checks.flatMap((path) => ['--check', path]);
  const dir = planted(t);
  commit(dir, { 'eslint.config.mjs': eslintConfig("['src/**']", '{}'), ...before });
  const bed = bedFromMain(dir, 'any-type');
  const tip = commit(bed, check);
  const base = commit(dir, { 'src/b.ts': 'export const b = 1;\n' });
  const added = cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'commit:aaa1111']);
  assert.equal(added.status, 0, added.stderr);
  writeCensus(dir, base);
  assert.equal(cli(dir, ['claim', '--class', 'any-type']).status, 0);
  const closed = cli(dir, ['close-class', '--class', 'any-type', '--tended', bedBy('any-type', tip), ...checkFlags]);
  assert.equal(closed.status, 0, closed.stderr);

  return { dir, bed, tip };
}

export function editCheckByHand(garden: string, check: string): void {
  [...logFiles(garden)]
    .filter(([, event]) => event['kind'] === 'tended')
    .forEach(([path, event]) => {
      writeToLogByHand(garden, path, JSON.stringify({ ...event, check }));
    });
}

export function homeAt(t: TestContext, folder: string): void {
  envAt(t, ['HOME', 'USERPROFILE'], folder);
}

/** Points os.tmpdir() at folder for this test, on Windows (TEMP, TMP) and elsewhere (TMPDIR). */
export function tempAt(t: TestContext, folder: string): void {
  envAt(t, ['TEMP', 'TMP', 'TMPDIR'], folder);
}

function envAt(t: TestContext, names: readonly string[], folder: string): void {
  names.forEach((name) => {
    const was = process.env[name];
    t.after(() => {
      if (was === undefined) {
        Reflect.deleteProperty(process.env, name);
      } else {
        process.env[name] = was;
      }
    });
    process.env[name] = folder;
  });
}
