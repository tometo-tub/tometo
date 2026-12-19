import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sharedBedGuard } from './garden-host.ts';
import { serve } from './test-serve.ts';

const rule = { ruleset_source_type: 'Repository', ruleset_source: 'o/r', ruleset_id: 1 };
const updateRule = { ...rule, type: 'update' };
const creationRule = { ...rule, type: 'creation' };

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

test("a GitHub origin whose host restricts both updates and creations of the class's shared bed guards it", () => {
  const { urls, ask } = asked([updateRule, creationRule]);

  assert.deepEqual(
    [sharedBedGuard('https://github.com/o/r.git', 'any-type', ask), urls],
    ['guarded', ['https://api.github.com/repos/o/r/rules/branches/tometo/beds/any-type']],
  );
});

test('a host that restricts updates but not creations leaves the shared bed open, as any writer can create it anew', () => {
  assert.equal(sharedBedGuard('https://github.com/o/r', 'any-type', asked([updateRule]).ask), 'open');
});

test("an update rule that lets the branch follow its upstream's leaves the shared bed open", () => {
  const followsUpstream = { ...updateRule, parameters: { update_allows_fetch_and_merge: true } };
  const followsNothing = { ...updateRule, parameters: { update_allows_fetch_and_merge: false } };

  assert.deepEqual(
    [
      [followsUpstream, creationRule],
      [followsNothing, creationRule],
    ].map((rules) => sharedBedGuard('https://github.com/o/r', 'any-type', asked(rules).ask)),
    ['open', 'guarded'],
  );
});

test('rules that restrict neither updates nor creations leave the shared bed open', () => {
  const { ask } = asked([
    { ...rule, type: 'non_fast_forward' },
    { ...rule, type: 'deletion' },
  ]);

  assert.equal(sharedBedGuard('https://github.com/o/r', 'any-type', ask), 'open');
});

test('an answer the host could not give, or that is not a list of rules, is not known', () => {
  assert.deepEqual(
    [undefined, { message: 'Not Found' }, [{ kind: 'update' }], 'update'].map((answer) =>
      sharedBedGuard('https://github.com/o/r', 'any-type', asked(answer).ask),
    ),
    ['unknown', 'unknown', 'unknown', 'unknown'],
  );
});

test("the SSH forms of a GitHub origin ask about the same repository's shared bed", () => {
  const { urls, ask } = asked([]);
  sharedBedGuard('git@github.com:o/r.git', 'any-type', ask);
  sharedBedGuard('ssh://git@github.com/o/r.git', 'any-type', ask);

  assert.deepEqual(urls, [
    'https://api.github.com/repos/o/r/rules/branches/tometo/beds/any-type',
    'https://api.github.com/repos/o/r/rules/branches/tometo/beds/any-type',
  ]);
});

test('an origin on another host, on a path, or naming more than an owner and a repository is open and not asked', () => {
  const { urls, ask } = asked([updateRule, creationRule]);

  assert.deepEqual(
    [
      'https://gitlab.com/o/r.git',
      'D:/repos/r.git',
      'https://github.com/o/r/extra',
      'https://github.com.evil.example/o/r',
      'https://github.com/o/../r',
    ].map((url) => sharedBedGuard(url, 'any-type', ask)),
    ['open', 'open', 'open', 'open', 'open'],
  );
  assert.deepEqual(urls, []);
});

// Answers as GitHub's rules endpoint would for the classes guarded and listed, a body that is not JSON for the class
// garbled, and 404 for any other path.
const rulesServer = `require("node:http").createServer((request, response) => {
  const rules = '[{"type":"update"},{"type":"creation"}]';
  const bodies = { "/repos/o/r/rules/branches/tometo/beds/guarded": rules, "/repos/o/r/rules/branches/tometo/beds/garbled": "<html>" };
  const body = bodies[request.url];
  response.writeHead(body === undefined ? 404 : 200, { "content-type": "application/json" });
  response.end(body ?? '{"message":"Not Found"}');
}).listen(0, "127.0.0.1", function () { process.stdout.write(String(this.address().port)); });`;

test('the host is asked over HTTP: a 200 with rules guards, a body that is not JSON or a 404 is not known', async (t) => {
  const port = await serve(t, rulesServer);
  const apiBase = `http://127.0.0.1:${port}`;

  assert.deepEqual(
    ['guarded', 'garbled', 'missing'].map((bedClass) =>
      sharedBedGuard('https://github.com/o/r', bedClass, undefined, apiBase),
    ),
    ['guarded', 'unknown', 'unknown'],
  );
});
