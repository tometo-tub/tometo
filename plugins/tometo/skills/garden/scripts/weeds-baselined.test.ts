// Run: node --test weeds-baselined.test.ts
// What a tended close-class leaves open under --baselined, and the census duplicate name a duplicate-function add
// records, which that close holds a weed by.
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { weedId } from './log.ts';
import { commit } from './test-repo.ts';
import { censusText, planted, writeCensusText } from './test-garden.ts';
import { logFiles } from './test-log.ts';
import { addWeed, cli, cliChecked, closeUnderClaim, tendedBy } from './test-weeds.ts';

test('a tended close-class leaves the weeds named in --baselined open and closes the rest', (t) => {
  const dir = planted(t);
  const weeds = ['src/a.ts:1', 'src/b.ts:1', 'src/c.ts:1'].map((where) => {
    cli(dir, ['add', '--class', 'any-type', '--where', where, '--source', 'census:any-type']);

    return weedId('any-type', where, 'census:any-type');
  });
  const [, b = '', c = ''] = weeds;
  const by = tendedBy(dir, 'any-type', {
    'eslint.config.mjs': "export default [{ files: ['src/b.ts', 'src/c.ts'], rules: {} }];\n",
  });

  const closed = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
    '--baselined',
    `${b},${c}`,
  ]);
  const open = cli(dir, ['list', '--class', 'any-type'])
    .stdout.split('\n')
    .filter((row) => row !== '')
    .map((row) => row.split(' ')[0]);

  assert.deepEqual([closed.status, closed.stdout, open], [0, 'closed 1; local\n', [b, c]]);
});

test('a tended close-class takes a --baselined weed whose file one of its --check files names', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  const by = tendedBy(dir, 'any-type', {
    'eslint.config.mjs': 'export default [];\n',
    'checks/baseline.json': '["src/b.ts"]\n',
  });

  const closed = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
    '--check',
    'checks/baseline.json',
    '--baselined',
    weedId('any-type', 'src/b.ts:1', 'census:any-type'),
  ]);

  assert.deepEqual([closed.status, closed.stderr, closed.stdout], [0, '', 'closed 1; local\n']);
});

test('a tended close-class takes a --baselined weed whose file a --check file names from ./, ../ or as an absolute path', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/c.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/d.ts:1', '--source', 'census:any-type']);
  const by = tendedBy(dir, 'any-type', {
    'tsconfig.json': '{ "exclude": ["./src/b.ts", "/work/repo/src/c.ts", "../../src/d.ts"] }\n',
  });

  const closed = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'tsconfig.json',
    '--baselined',
    ['b', 'c', 'd'].map((file) => weedId('any-type', `src/${file}.ts:1`, 'census:any-type')).join(','),
  ]);

  assert.deepEqual([closed.status, closed.stderr, closed.stdout], [0, '', 'closed 1; local\n']);
});

test('a tended close-class refuses a --baselined weed whose file no --check file names, and closes nothing', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  const b = weedId('any-type', 'src/b.ts:1', 'census:any-type');
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': "export default [{ ignores: ['src/c.ts'] }];\n" });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
    '--baselined',
    b,
  ]);

  assert.deepEqual(
    [result.status, result.stderr, cli(dir, ['list']).stdout.split('\n').length - 1],
    [1, `weeds close-class: ${b} is in no baseline: no --check file at ${by} names src/b.ts\n`, 2],
  );
});

test('a tended close-class refuses a --baselined weed whose path a --check file names only under a named folder', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  const b = weedId('any-type', 'src/b.ts:1', 'census:any-type');
  // The folder opens the file, so nothing before it can hide that it is a named folder.
  const by = tendedBy(dir, 'any-type', { 'checks/baseline.txt': 'b/src/b.ts\n' });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'checks/baseline.txt',
    '--baselined',
    b,
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [1, `weeds close-class: ${b} is in no baseline: no --check file at ${by} names src/b.ts\n`],
  );
});

test('a tended close-class refuses a --baselined weed whose path a --check file names only inside a longer absolute path', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  const b = weedId('any-type', 'src/b.ts:1', 'census:any-type');
  const by = tendedBy(dir, 'any-type', { 'checks/baseline.txt': '/repo/xsrc/b.ts\n' });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'checks/baseline.txt',
    '--baselined',
    b,
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [1, `weeds close-class: ${b} is in no baseline: no --check file at ${by} names src/b.ts\n`],
  );
});

test('a tended close-class reads past a match under a named folder to one that starts a character later', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', '@@:1', '--source', 'census:any-type']);
  // `@` is no path character, so the second `@@` stands alone, with no folder before it.
  const by = tendedBy(dir, 'any-type', { 'checks/baseline.txt': 'x/@@@\n' });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'checks/baseline.txt',
    '--baselined',
    weedId('any-type', '@@:1', 'census:any-type'),
  ]);

  assert.deepEqual([result.status, result.stderr, result.stdout], [0, '', 'closed 1; local\n']);
});

test('a tended close-class refuses a --baselined weed whose path a --check file holds only inside a longer path', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  const b = weedId('any-type', 'src/b.ts:1', 'census:any-type');
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': "export default [{ ignores: ['lib/src/b.tsx'] }];\n" });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
    '--baselined',
    b,
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [1, `weeds close-class: ${b} is in no baseline: no --check file at ${by} names src/b.ts\n`],
  );
});

interface BaselinedClose {
  readonly weedClass?: string;
  readonly duplicates?: Readonly<Record<string, readonly string[]>>;
  readonly base: Readonly<Record<string, string>>;
  readonly bed: Readonly<Record<string, string>>;
  // Committed on the checkout after the bed forked.
  readonly head?: Readonly<Record<string, string>>;
  // The weed `src/a.ts:1` is held; this one is baselined.
  readonly baselined: string;
}

// A tended close of src/a.ts:1 and the baselined weed, with a census of `duplicates` taken at the base.
function baselinedClose(t: TestContext, setup: BaselinedClose) {
  const { weedClass = 'duplicate-function', duplicates = { later: ['src/a.ts', 'src/b.ts'] } } = setup;
  const dir = planted(t);
  const base = commit(dir, setup.base);
  writeCensusText(dir, censusText(base, { duplicates }));

  // With no --census, as the tend pass adds, so the adds record no name.
  for (const where of ['src/a.ts:1', setup.baselined]) {
    cli(dir, ['add', '--class', weedClass, '--where', where, '--source', 'census:duplicate']);
  }

  const id = weedId(weedClass, setup.baselined, 'census:duplicate');
  const by = tendedBy(dir, weedClass, { 'checks/baseline.json': '["src/b.ts"]\n', ...setup.bed });

  if (setup.head !== undefined) {
    commit(dir, setup.head);
  }

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    weedClass,
    '--tended',
    by,
    '--check',
    'checks/baseline.json',
    '--baselined',
    id,
  ]);

  return { id, by, result: [result.status, result.stderr, result.stdout] };
}

const laterTwice = {
  'src/a.ts': 'export function later(): void {}\n',
  'src/b.ts': 'export function later(): void {}\n',
};

function addedNames(dir: string): readonly unknown[] {
  return [...logFiles(dir).values()].filter((event) => event['op'] === 'add').map((event) => event['name']);
}

// A checkout whose src/a.ts and src/b.ts both hold `text`, with a census of that commit in which both define the
// duplicate names later and share.
function twoNamesCensused(t: TestContext, text: string): { readonly dir: string; readonly census: string } {
  const dir = planted(t);
  const census = commit(dir, { 'src/a.ts': text, 'src/b.ts': text });
  writeCensusText(
    dir,
    censusText(census, { duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] } }),
  );

  return { dir, census };
}

// A duplicate-function add of `where`, as a seed pass makes it, naming the census its lines are numbered on.
function addDuplicate(dir: string, where: string, census: string): void {
  cliChecked(dir, [
    'add',
    '--class',
    'duplicate-function',
    '--where',
    where,
    '--source',
    'census:duplicate',
    '--census',
    census,
  ]);
}

const laterThenShare = 'export function later(): void {}\nexport function share(): void {}\n';

test('a duplicate-function weed added on a line records the census name that line defines', (t) => {
  const { dir, census } = twoNamesCensused(t, 'export function share(): void {}\nexport function later(): void {}\n');

  addDuplicate(dir, 'src/a.ts:2', census);

  assert.deepEqual(addedNames(dir), ['later']);
});

test('a weed of another class added on a line that defines a census duplicate name records no name', (t) => {
  const { dir, census } = twoNamesCensused(t, laterThenShare);

  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type', '--census', census]);

  assert.deepEqual(addedNames(dir), [undefined]);
});

test('an add with no --census records no name, as its line is numbered on the base and not on the census', (t) => {
  const { dir } = twoNamesCensused(t, laterThenShare);

  cli(dir, ['add', '--class', 'duplicate-function', '--where', 'src/a.ts:1', '--source', 'census:duplicate']);

  assert.deepEqual(addedNames(dir), [undefined]);
});

test('an add reads the line at the census commit, as the census numbers lines, though HEAD moved on', (t) => {
  const { dir, census } = twoNamesCensused(t, laterThenShare);
  commit(dir, { 'src/a.ts': 'export function share(): void {}\nexport function later(): void {}\n' });

  addDuplicate(dir, 'src/a.ts:1', census);

  assert.deepEqual(addedNames(dir), ['later']);
});

test('a tended close-class holds a weed by the name it recorded, though its line moved before the bed forked', (t) => {
  const { dir, census } = twoNamesCensused(t, laterThenShare);
  addDuplicate(dir, 'src/a.ts:1', census);
  commit(dir, { 'src/a.ts': `// moved\n${laterThenShare}` });
  const by = tendedBy(dir, 'duplicate-function', {
    'checks/baseline.json': '["src/a.ts", "src/b.ts"]\n',
    'src/a.ts': '// moved\nexport function afterDelay(): void {}\nexport function share(): void {}\n',
  });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'duplicate-function',
    '--tended',
    by,
    '--check',
    'checks/baseline.json',
  ]);

  assert.deepEqual([result.status, result.stderr, result.stdout], [0, '', 'closed 1; local\n']);
});

test('a tended close-class refuses a --baselined duplicate-function weed whose copy the bed renamed away', (t) => {
  const { id, by, result } = baselinedClose(t, {
    base: laterTwice,
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a tended close-class keeps open a --baselined duplicate-function weed whose file at the bed still defines it', (t) => {
  const { result } = baselinedClose(t, {
    base: laterTwice,
    bed: { 'src/b.ts': 'import x from "x";\n\nexport function later(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a tended close-class refuses to close a held duplicate-function weed whose file a check names and still defines', (t) => {
  const { by, result } = baselinedClose(t, {
    base: laterTwice,
    bed: { 'checks/baseline.json': '["src/a.ts", "src/b.ts"]\n' },
    baselined: 'src/b.ts:1',
  });
  const held = weedId('duplicate-function', 'src/a.ts:1', 'census:duplicate');

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${held} keeps a copy at ${by}: src/a.ts still defines later, and a --check file names it\n`,
    '',
  ]);
});

test('a tended close-class holds a duplicate-function weed whose only other copy left is one kept on purpose', (t) => {
  const dir = planted(t);
  const base = commit(dir, { 'src/a.ts': laterTwice['src/a.ts'], 'src/k.ts': laterTwice['src/b.ts'] });
  writeCensusText(dir, censusText(base, { duplicates: { later: ['src/a.ts', 'src/k.ts'] } }));
  cli(dir, ['add', '--class', 'duplicate-function', '--where', 'src/a.ts:1', '--source', 'census:duplicate']);
  cli(dir, ['add', '--class', 'duplicate-function', '--where', 'src/k.ts:1', '--source', 'census:duplicate']);
  cli(dir, [
    'close',
    '--id',
    weedId('duplicate-function', 'src/k.ts:1', 'census:duplicate'),
    '--keep',
    'src/k.ts:1 says this copy stays',
  ]);
  const by = tendedBy(dir, 'duplicate-function', { 'checks/defined-once.json': '["src/a.ts", "src/k.ts"]\n' });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'duplicate-function',
    '--tended',
    by,
    '--check',
    'checks/defined-once.json',
  ]);

  assert.deepEqual([result.status, result.stderr, result.stdout], [0, '', 'closed 1; local\n']);
});

test('a kept copy does not excuse a held duplicate-function weed whose name another file still defines', (t) => {
  const dir = planted(t);
  const later = laterTwice['src/a.ts'];
  const base = commit(dir, { 'src/a.ts': later, 'src/b.ts': later, 'src/k.ts': later });
  writeCensusText(dir, censusText(base, { duplicates: { later: ['src/a.ts', 'src/b.ts', 'src/k.ts'] } }));
  cli(dir, ['add', '--class', 'duplicate-function', '--where', 'src/a.ts:1', '--source', 'census:duplicate']);
  cli(dir, ['add', '--class', 'duplicate-function', '--where', 'src/k.ts:1', '--source', 'census:duplicate']);
  cli(dir, [
    'close',
    '--id',
    weedId('duplicate-function', 'src/k.ts:1', 'census:duplicate'),
    '--keep',
    'src/k.ts:1 says this copy stays',
  ]);
  const by = tendedBy(dir, 'duplicate-function', { 'checks/defined-once.json': '["src/a.ts", "src/k.ts"]\n' });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'duplicate-function',
    '--tended',
    by,
    '--check',
    'checks/defined-once.json',
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [
      1,
      `weeds close-class: ${weedId('duplicate-function', 'src/a.ts:1', 'census:duplicate')} keeps a copy at ${by}: src/a.ts still defines later, and a --check file names it\n`,
    ],
  );
});

test('a copy kept of one name does not excuse a held weed of another name its file defines too', (t) => {
  const { dir, census } = twoNamesCensused(t, laterThenShare);
  addDuplicate(dir, 'src/a.ts:2', census);
  addDuplicate(dir, 'src/b.ts:1', census);
  cli(dir, [
    'close',
    '--id',
    weedId('duplicate-function', 'src/b.ts:1', 'census:duplicate'),
    '--keep',
    'src/b.ts:1 says this copy of later stays',
  ]);
  const by = tendedBy(dir, 'duplicate-function', { 'checks/defined-once.json': '["src/a.ts"]\n' });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'duplicate-function',
    '--tended',
    by,
    '--check',
    'checks/defined-once.json',
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [
      1,
      `weeds close-class: ${weedId('duplicate-function', 'src/a.ts:2', 'census:duplicate')} keeps a copy at ${by}: src/a.ts still defines share, and a --check file names it\n`,
    ],
  );
});

test('a held weed that keeps copies of two names has both named in the refusal', (t) => {
  const twoNames = 'export function later(): void {}\nexport function share(): void {}\n';
  const { by, result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] },
    // Line 1 defines neither name, so the weed covers both.
    base: { 'src/a.ts': `// a\n${twoNames}`, 'src/b.ts': twoNames },
    bed: { 'checks/baseline.json': '["src/a.ts", "src/b.ts"]\n' },
    baselined: 'src/b.ts',
  });
  const held = weedId('duplicate-function', 'src/a.ts:1', 'census:duplicate');

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${held} keeps a copy at ${by}: src/a.ts still defines later, share, and a --check file names it\n`,
    '',
  ]);
});

test('a tended close-class holds a duplicate-function weed whose file a check names once the bed renamed its copy', (t) => {
  const { result } = baselinedClose(t, {
    base: laterTwice,
    bed: {
      'checks/baseline.json': '["src/a.ts", "src/b.ts"]\n',
      'src/a.ts': 'export function afterDelay(): void {}\n',
    },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

const isRecord = 'export function isRecord(): void {}\n';
const isRecordInCore = { 'src/core.ts': isRecord };

test('a tended close-class refuses a held duplicate-function weed whose file the bed renamed onto a name another file defines', (t) => {
  const { by, result } = baselinedClose(t, {
    base: { ...laterTwice, ...isRecordInCore },
    bed: { 'src/a.ts': isRecord },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: the bed plants a new duplicate at ${by}: src/a.ts defines isRecord, which src/core.ts defines too\n`,
    '',
  ]);
});

test('a tended close-class refuses a --baselined duplicate-function weed whose file the bed gave a name another file defines', (t) => {
  const { by, result } = baselinedClose(t, {
    base: { ...laterTwice, ...isRecordInCore },
    bed: {
      'src/a.ts': 'export function afterDelay(): void {}\n',
      'src/b.ts': `export function later(): void {}\n${isRecord}`,
    },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: the bed plants a new duplicate at ${by}: src/b.ts defines isRecord, which src/core.ts defines too\n`,
    '',
  ]);
});

test('a tended close-class refuses a rename onto a name the census lists as a duplicate of other files', (t) => {
  const { by, result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], isRecord: ['src/core.ts', 'src/util.ts'] },
    base: { ...laterTwice, ...isRecordInCore, 'src/util.ts': isRecord },
    bed: { 'src/a.ts': isRecord },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: the bed plants a new duplicate at ${by}: src/a.ts defines isRecord, which src/core.ts defines too\n`,
    '',
  ]);
});

test('a tended close-class refuses a file the bed added that defines a name another file defines', (t) => {
  const { by, result } = baselinedClose(t, {
    base: { ...laterTwice, ...isRecordInCore },
    bed: { 'src/a.ts': 'export function afterDelay(): void {}\n', 'src/shared/is-record.ts': isRecord },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: the bed plants a new duplicate at ${by}: src/shared/is-record.ts defines isRecord, which src/core.ts defines too\n`,
    '',
  ]);
});

test('a tended close-class with no census keeps a baselined copy the bed left in place open', (t) => {
  const dir = planted(t);
  commit(dir, laterTwice);
  cli(dir, ['add', '--class', 'duplicate-function', '--where', 'src/a.ts:1', '--source', 'census:duplicate']);
  cli(dir, ['add', '--class', 'duplicate-function', '--where', 'src/b.ts:1', '--source', 'census:duplicate']);
  const by = tendedBy(dir, 'duplicate-function', {
    'checks/baseline.json': '["src/b.ts"]\n',
    'src/a.ts': 'export function afterDelay(): void {}\n',
  });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'duplicate-function',
    '--tended',
    by,
    '--check',
    'checks/baseline.json',
    '--baselined',
    weedId('duplicate-function', 'src/b.ts:1', 'census:duplicate'),
  ]);

  assert.deepEqual([result.status, result.stderr, result.stdout], [0, '', 'closed 1; local\n']);
});

test('a name the bed gives a weed file counts no definition in a test file, a declaration file or a dot folder, as the census does', (t) => {
  const { result } = baselinedClose(t, {
    base: {
      ...laterTwice,
      'src/core.test.ts': isRecord,
      'src/core.spec.ts': isRecord,
      'src/core.d.ts': isRecord,
      '.config/core.ts': isRecord,
    },
    bed: { 'src/a.ts': isRecord },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test("a name the bed gives a weed file counts no definition in a path the checkout's patterns exclude, as the census does", (t) => {
  const { result } = baselinedClose(t, {
    base: {
      ...laterTwice,
      '.tometo/patterns.json': '{ "exclude": ["vendor/**"], "patterns": [] }\n',
      'vendor/core.ts': isRecord,
    },
    bed: { 'src/a.ts': isRecord },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a tended close-class holds the shared definition once the bed made its group import it, though a check names its file', (t) => {
  const { result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/c.ts', 'src/d.ts'] },
    base: { ...laterTwice, 'src/c.ts': 'export function share(): void {}\n' },
    bed: {
      'checks/baseline.json': '["src/a.ts", "src/c.ts"]\n',
      'src/b.ts': 'import { later } from "./a.ts";\n\nexport const b = later;\n',
    },
    baselined: 'src/c.ts',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a tended close-class refuses a baselined duplicate-function weed queued by path whose names the bed removed', (t) => {
  const { id, by, result } = baselinedClose(t, {
    base: laterTwice,
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\n' },
    baselined: 'src/b.ts',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a weed queued by path in a file of two duplicate names stays baselined while the bed keeps one of them', (t) => {
  const twoNames = 'export function later(): void {}\nexport function share(): void {}\n';
  const { result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] },
    base: { 'src/a.ts': twoNames, 'src/b.ts': twoNames },
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\nexport function share(): void {}\n' },
    baselined: 'src/b.ts',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a weed on the line of one of two duplicate names is refused when the bed renames that one', (t) => {
  const twoNames = 'export function share(): void {}\nexport function later(): void {}\n';
  const { id, by, result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] },
    base: { 'src/a.ts': twoNames, 'src/b.ts': twoNames },
    bed: { 'src/b.ts': 'export function share(): void {}\nexport function afterDelay(): void {}\n' },
    baselined: 'src/b.ts:2',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a weed on a line whose add recorded no name is refused by the name its line defines where the bed forked, though HEAD moved on', (t) => {
  const twoNames = 'export function later(): void {}\nexport function share(): void {}\n';
  const { id, by, result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] },
    base: { 'src/a.ts': twoNames, 'src/b.ts': twoNames },
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\nexport function share(): void {}\n' },
    head: { 'src/b.ts': 'export function share(): void {}\nexport function later(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a weed queued by path whose names the bed all removed is refused with every name', (t) => {
  const twoNames = 'export function later(): void {}\nexport function share(): void {}\n';
  const { id, by, result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], share: ['src/a.ts', 'src/b.ts'] },
    base: { 'src/a.ts': twoNames, 'src/b.ts': twoNames },
    bed: { 'src/b.ts': 'export const b = 1;\n' },
    baselined: 'src/b.ts',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later, share\n`,
    '',
  ]);
});

test('a weed queued by path is refused when the bed renames its name to a duplicate name of other files', (t) => {
  const { id, by, result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/b.ts'], zed: ['src/c.ts', 'src/d.ts'] },
    base: laterTwice,
    bed: { 'src/b.ts': 'export function zed(): void {}\n' },
    baselined: 'src/b.ts',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a duplicate-function weed whose file is in no group of the census stays baselined', (t) => {
  const { result } = baselinedClose(t, {
    duplicates: { later: ['src/a.ts', 'src/c.ts'] },
    base: laterTwice,
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a baselined duplicate-function weed whose file the bed does not hold is refused', (t) => {
  const { id, by, result } = baselinedClose(t, {
    base: { 'src/a.ts': 'export function later(): void {}\n' },
    bed: {},
    baselined: 'src/b.ts',
  });

  assert.deepEqual(result, [
    1,
    `weeds close-class: ${id} has no copy at ${by}: src/b.ts no longer defines later\n`,
    '',
  ]);
});

test('a bed file that opens with a byte order mark still defines the name on its first line', (t) => {
  const { result } = baselinedClose(t, {
    base: laterTwice,
    bed: { 'src/b.ts': '\u{FEFF}export function later(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a tended close-class of another class leaves its baselined weed open whatever the bed renamed', (t) => {
  const { result } = baselinedClose(t, {
    weedClass: 'any-type',
    base: laterTwice,
    bed: { 'src/b.ts': 'export function afterDelay(): void {}\n' },
    baselined: 'src/b.ts:1',
  });

  assert.deepEqual(result, [0, '', 'closed 1; local\n']);
});

test('a tended close-class refuses a --baselined id that is no open weed of the class, and closes nothing', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'hollow-assertion', '--where', 'src/b.ts:1', '--source', 'census:x']);
  const other = weedId('hollow-assertion', 'src/b.ts:1', 'census:x');
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': 'export default [];\n' });

  const results = ['0123456789', other].map((id) =>
    closeUnderClaim(dir, [
      'close-class',
      '--class',
      'any-type',
      '--tended',
      by,
      '--check',
      'eslint.config.mjs',
      '--baselined',
      id,
    ]),
  );

  assert.deepEqual(
    [results.map(({ status, stderr }) => [status, stderr]), cli(dir, ['list']).stdout.split('\n').length - 1],
    [
      [
        [1, 'weeds close-class: 0123456789 is no open weed of any-type\n'],
        [1, `weeds close-class: ${other} is no open weed of any-type\n`],
      ],
      2,
    ],
  );
});

test('a tended close-class that baselines every open weed is refused: its check holds none of them', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': "export default [{ ignores: ['src/a.ts'] }];\n" });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
    '--baselined',
    weedId('any-type', 'src/a.ts:1', 'census:any-type'),
  ]);

  assert.deepEqual(
    [result.status, result.stderr, cli(dir, ['list']).stdout.split('\n').length - 1],
    [1, 'weeds close-class: every open weed of any-type is baselined; the check holds none of them\n', 1],
  );
});

test('a tended close-class with no --baselined finds nothing open once its class has no open weed left', (t) => {
  const dir = planted(t);
  const id = addWeed(dir, 'src/a.ts:1');
  cliChecked(dir, ['claim', '--class', 'any-type']);
  cliChecked(dir, ['close', '--id', id, '--one-off', 'fixed by hand']);
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': 'export default [];\n' });

  const result = cli(dir, ['close-class', '--class', 'any-type', '--tended', by, '--check', 'eslint.config.mjs']);

  assert.deepEqual([result.status, result.stderr], [1, 'weeds close-class: nothing open for any-type\n']);
});

test('a --baselined weed no check names is refused before a --baselined id that is no open weed', (t) => {
  const dir = planted(t);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/a.ts:1', '--source', 'census:any-type']);
  cli(dir, ['add', '--class', 'any-type', '--where', 'src/b.ts:1', '--source', 'census:any-type']);
  const b = weedId('any-type', 'src/b.ts:1', 'census:any-type');
  const by = tendedBy(dir, 'any-type', { 'eslint.config.mjs': "export default [{ ignores: ['src/c.ts'] }];\n" });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'any-type',
    '--tended',
    by,
    '--check',
    'eslint.config.mjs',
    '--baselined',
    `0123456789,${b}`,
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [1, `weeds close-class: ${b} is in no baseline: no --check file at ${by} names src/b.ts\n`],
  );
});

test('a --baselined duplicate-function weed with no copy left is refused before every open weed counts as baselined', (t) => {
  const dir = planted(t);
  const base = commit(dir, laterTwice);
  writeCensusText(dir, censusText(base, { duplicates: { later: ['src/a.ts', 'src/b.ts'] } }));
  const ids = ['src/a.ts:1', 'src/b.ts:1'].map((where) => {
    cli(dir, ['add', '--class', 'duplicate-function', '--where', where, '--source', 'census:duplicate']);

    return weedId('duplicate-function', where, 'census:duplicate');
  });
  const by = tendedBy(dir, 'duplicate-function', {
    'checks/baseline.json': '["src/a.ts", "src/b.ts"]\n',
    'src/b.ts': 'export function afterDelay(): void {}\n',
  });

  const result = closeUnderClaim(dir, [
    'close-class',
    '--class',
    'duplicate-function',
    '--tended',
    by,
    '--check',
    'checks/baseline.json',
    '--baselined',
    ids.join(','),
  ]);

  assert.deepEqual(
    [result.status, result.stderr],
    [1, `weeds close-class: ${ids[1] ?? ''} has no copy at ${by}: src/b.ts no longer defines later\n`],
  );
});
