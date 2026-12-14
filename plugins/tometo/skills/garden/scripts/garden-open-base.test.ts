// Run: node --test garden-open-base.test.ts
// The base garden.ts open reports when no --base is given and only origin's census names it.
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { git } from './test-repo.ts';
import { planted, runGarden, writeCensus } from './test-garden.ts';

test('open without a base in a clone with no main or master reports the base of the census its sync fetches', (t) => {
  const source = planted(t);
  git(source, ['branch', '-q', '-m', 'main', 'trunk']);
  writeCensus(source, git(source, ['rev-parse', 'trunk']), 'trunk');
  const clone = join(dirname(source), 'clone');
  git(dirname(source), ['clone', '-q', source, clone]);
  git(clone, ['config', 'user.name', 'test']);
  git(clone, ['config', 'user.email', 'test@example.com']);

  const result = runGarden(clone, ['open']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.summary.get('base'), 'trunk');
});
