import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { readJson } from './read-json.ts';

function fileHolding(t: TestContext, text: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'read-json-'));
  t.after(() => {
    rmSync(folder, { recursive: true, force: true });
  });
  const file = join(folder, 'x.json');
  writeFileSync(file, text);

  return file;
}

test('readJson returns the value a JSON file holds', (t) => {
  assert.deepEqual(readJson(fileHolding(t, '{ "a": [1] }')), { a: [1] });
});

test('readJson names a file that is not JSON and keeps the parser error as its cause', (t) => {
  const file = fileHolding(t, '{');

  assert.throws(
    () => readJson(file),
    (error: unknown) =>
      error instanceof Error && error.message === `${file} is not JSON` && error.cause instanceof SyntaxError,
  );
});
