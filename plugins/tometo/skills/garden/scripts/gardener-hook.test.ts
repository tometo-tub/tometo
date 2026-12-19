import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hookOutput, refusal } from './gardener-hook.ts';

const pluginRoot = 'D:/plugins/tometo';
const gardener = 'tometo:gardener';

function bash(command: string, agentType?: string): unknown {
  return {
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command },
    ...(agentType === undefined ? {} : { agent_type: agentType }),
  };
}

test('a call from the main session or another agent passes whatever it runs', () => {
  assert.deepEqual(
    [refusal(bash('git push origin main'), pluginRoot), refusal(bash('rm -rf src', 'other:agent'), pluginRoot)],
    [undefined, undefined],
  );
});

test("the gardener may run the plugin's scripts", () => {
  assert.equal(
    refusal(bash('node "D:/plugins/tometo/skills/garden/scripts/weeds.ts" add --class x', gardener), pluginRoot),
    undefined,
  );
});

test('the gardener may read the repository through git show, log, ls-tree and grep, and ask for the node version', () => {
  const commands = [
    'node --version',
    'git show main:docs/adr/0001.md',
    'git log --no-merges --format=%h%x20%s -n 300 main',
    'git ls-tree -r --name-only main',
    'git grep -n TODO main',
  ];

  assert.deepEqual(
    commands.map((command) => refusal(bash(command, gardener), pluginRoot)),
    commands.map(() => undefined),
  );
});

test('git options that write a file or start a program are refused', () => {
  const commands = [
    'git log --output=x.txt main',
    'git log --output x.txt main',
    'git log --out=x.txt main',
    'git grep -Ovim TODO',
    'git grep --open-files-in-pager=vim TODO',
    'git show --ext-diff main',
    'git log -p --textconv main',
  ];

  assert.deepEqual(
    commands.filter((command) => refusal(bash(command, gardener), pluginRoot) === undefined),
    [],
  );
});

test('a command that chains, pipes, redirects or substitutes is refused', () => {
  const show = 'git show main:a.ts';
  const commands = [
    `${show}; git push`,
    `${show} && git push`,
    `${show} | sh`,
    `${show} > a.ts`,
    `${show} < a.ts`,
    `(${show})`,
    `${show}\ngit push`,
    'git show $(git push)',
    'git show `git push`',
    'git show "$(git push)"',
    'git show main:$HOME',
  ];

  assert.deepEqual(
    commands.filter((command) => refusal(bash(command, gardener), pluginRoot) === undefined),
    [],
  );
});

test('quotes hold shell characters as text', () => {
  const add = 'node D:/plugins/tometo/skills/garden/scripts/weeds.ts add --note';

  assert.deepEqual(
    [
      refusal(bash(`${add} "a; b | c > d"`, gardener), pluginRoot),
      refusal(bash(`${add} 'a $b \`c\`'`, gardener), pluginRoot),
    ],
    [undefined, undefined],
  );
});

test('a quote left open is refused', () => {
  assert.notEqual(refusal(bash('git show "main:a.ts', gardener), pluginRoot), undefined);
});

test('double quotes may escape a quote and a backslash, tabs separate words, and an empty quoted word is a word', () => {
  const script = 'D:/plugins/tometo/skills/garden/scripts/weeds.ts';

  assert.deepEqual(
    [
      refusal(bash(`node\t${script} add --note "say \\"hi\\" \\\\ \\$5"`, gardener), pluginRoot),
      typeof refusal(bash(`node "" ${script}`, gardener), pluginRoot),
    ],
    [undefined, 'string'],
  );
});

test('a script path matches the plugin root across Windows separators and drive-letter case', () => {
  const windowsRoot = 'D:\\plugins\\tometo';

  assert.deepEqual(
    [
      refusal(bash('node d:/plugins/tometo/skills/garden/scripts/weeds.ts lines', gardener), windowsRoot),
      refusal(bash('node "D:\\plugins\\tometo\\skills\\garden\\scripts\\weeds.ts" lines', gardener), windowsRoot),
    ],
    [undefined, undefined],
  );
});

test('the hook denies a refused call with its reason and prints nothing for an allowed one', () => {
  const push = JSON.stringify(bash('git push', gardener));
  const show = JSON.stringify(bash('git show main:a.ts', gardener));

  assert.deepEqual(
    [JSON.parse(hookOutput(push, pluginRoot)), hookOutput(show, pluginRoot)],
    [
      {
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: refusal(bash('git push', gardener), pluginRoot),
        },
      },
      '',
    ],
  );
});

test('a plugin root given with a trailing separator matches its scripts', () => {
  assert.equal(
    refusal(bash('node D:/plugins/tometo/skills/garden/scripts/weeds.ts lines', gardener), 'D:\\plugins\\tometo\\'),
    undefined,
  );
});

test('a script path that climbs out of the plugin is refused', () => {
  assert.notEqual(
    refusal(bash('node D:/plugins/tometo/skills/garden/scripts/../../../../../repo/x.ts', gardener), pluginRoot),
    undefined,
  );
});

test('the gardener may not push', () => {
  assert.match(refusal(bash('git push origin main', gardener), pluginRoot) ?? '', /git push/);
});
