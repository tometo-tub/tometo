import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { machinePathTest } from './store-log.ts';
import { homeAt, tempAt } from './test-weeds.ts';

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
