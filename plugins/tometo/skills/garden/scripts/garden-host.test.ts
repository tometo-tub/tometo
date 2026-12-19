import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bedUpdatesRestricted } from './garden-host.ts';

const updateRule = { type: 'update', ruleset_source_type: 'Repository', ruleset_source: 'o/r', ruleset_id: 1 };

function asked(answer: unknown): { readonly urls: string[]; readonly ask: (url: string) => unknown } {
  const urls: string[] = [];

  return {
    urls,
    ask: (url) => {
      urls.push(url);

      return answer;
    },
  };
}

test("a GitHub origin whose host lists an update rule for the class's shared bed restricts its updates", () => {
  const { urls, ask } = asked([updateRule]);

  assert.deepEqual(
    [bedUpdatesRestricted('https://github.com/o/r.git', 'any-type', ask), urls],
    [true, ['https://api.github.com/repos/o/r/rules/branches/tometo/beds/any-type']],
  );
});

test('rules that do not restrict updates leave the shared bed unrestricted', () => {
  const { ask } = asked([
    { ...updateRule, type: 'non_fast_forward' },
    { ...updateRule, type: 'deletion' },
  ]);

  assert.equal(bedUpdatesRestricted('https://github.com/o/r', 'any-type', ask), false);
});

test('an answer the host could not give, or that is not a list of rules, leaves the shared bed unrestricted', () => {
  assert.deepEqual(
    [undefined, { message: 'Not Found' }, [{ kind: 'update' }], 'update'].map((answer) =>
      bedUpdatesRestricted('https://github.com/o/r', 'any-type', asked(answer).ask),
    ),
    [false, false, false, false],
  );
});

test("the SSH forms of a GitHub origin ask about the same repository's shared bed", () => {
  const { urls, ask } = asked([]);
  bedUpdatesRestricted('git@github.com:o/r.git', 'any-type', ask);
  bedUpdatesRestricted('ssh://git@github.com/o/r.git', 'any-type', ask);

  assert.deepEqual(urls, [
    'https://api.github.com/repos/o/r/rules/branches/tometo/beds/any-type',
    'https://api.github.com/repos/o/r/rules/branches/tometo/beds/any-type',
  ]);
});

test('an origin on another host, on a path, or naming more than an owner and a repository is not asked', () => {
  const { urls, ask } = asked([updateRule]);

  assert.deepEqual(
    [
      'https://gitlab.com/o/r.git',
      'D:/repos/r.git',
      'https://github.com/o/r/extra',
      'https://github.com.evil.example/o/r',
      'https://github.com/o/../r',
    ].map((url) => bedUpdatesRestricted(url, 'any-type', ask)),
    [false, false, false, false, false],
  );
  assert.deepEqual(urls, []);
});
