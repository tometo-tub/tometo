// Run: node --test store-git-lines.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linesOf } from './store-git.ts';

test('a file a batch read returned is split into its lines, and a missing one has none', () => {
  assert.deepEqual([linesOf({ kind: 'blob', text: 'a\nb' }), linesOf({ kind: 'missing' })], [['a', 'b'], []]);
});
