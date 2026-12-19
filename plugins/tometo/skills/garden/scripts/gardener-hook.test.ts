import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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

test("the gardener may run the garden skill's four scripts, quoted or not", () => {
  const commands = [
    'node "D:/plugins/tometo/skills/garden/scripts/weeds.ts" add --class x',
    "node 'D:/plugins/tometo/skills/garden/scripts/garden.ts' open",
    'node D:/plugins/tometo/skills/garden/scripts/census.ts --rev main',
    'node D:/plugins/tometo/skills/garden/scripts/diffs.ts planted main',
  ];

  assert.deepEqual(
    commands.map((command) => refusal(bash(command, gardener), pluginRoot)),
    commands.map(() => undefined),
  );
});

test('a refusal names everything the gardener may run', () => {
  assert.equal(
    refusal(bash('git push', gardener), pluginRoot),
    "The gardener runs only the garden scripts (node <plugin>/skills/garden/scripts/<garden|census|weeds|diffs>.ts), node --version, git show, log, ls-tree, grep, rev-parse without --output, --open-files-in-pager, --ext-diff, --textconv or grep's -O, and find with only -not -path -name -print, one command per call, with only letters, digits and _ . / : % = , @ + ^ ~ - outside quotes and no $ or backtick inside double quotes; refused `git push`.",
  );
});

test('another program is refused', () => {
  assert.notEqual(refusal(bash('rm -rf src', gardener), pluginRoot), undefined);
});

test('spaces before, between and after words are only separators', () => {
  assert.equal(refusal(bash('  git  show main:a.ts ', gardener), pluginRoot), undefined);
});

test('only an option word is read as an option', () => {
  const commands = ['git log --oneline main', "git grep -n 'x-Oy' main", 'git show main:docs--output.md'];

  assert.deepEqual(
    commands.map((command) => refusal(bash(command, gardener), pluginRoot)),
    commands.map(() => undefined),
  );
});

test("only the drive letter's case is ignored when a script path is compared", () => {
  assert.notEqual(
    refusal(bash('node D:/p/a:/tometo/skills/garden/scripts/weeds.ts lines', gardener), 'D:/p/A:/tometo'),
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
    'git rev-parse --short 96fbf2e986a0967be1239cb9b3a4512a6eada95',
    'git log -SFOO -GOops main',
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
    'git grep -nOvim TODO',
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
    `${show}\rgit push`,
    'git show $(git push)',
    'git show `git push`',
    'git show "$(git push)"',
    'git show "`git push`"',
    'git show main:$HOME',
  ];

  assert.deepEqual(
    commands.filter((command) => refusal(bash(command, gardener), pluginRoot) === undefined),
    [],
  );
});

test('unquoted characters bash would expand into other words are refused', () => {
  const commands = [
    'git log {--output=out.txt,HEAD}',
    'git grep {-Osh,PWNED}',
    'git log *',
    'git show main:a?',
    'git show [ab]',
    'git log !x',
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

test('double quotes may escape a quote, a backslash and a dollar sign', () => {
  assert.equal(
    refusal(
      bash('node D:/plugins/tometo/skills/garden/scripts/weeds.ts add --note "say \\"hi\\" \\\\ \\$5"', gardener),
      pluginRoot,
    ),
    undefined,
  );
});

test('a tab separates words', () => {
  assert.equal(refusal(bash('git\tshow\tmain:a.ts', gardener), pluginRoot), undefined);
});

test('an empty quoted word is a word, so it takes the place of the script', () => {
  assert.notEqual(
    refusal(bash('node "" D:/plugins/tometo/skills/garden/scripts/weeds.ts', gardener), pluginRoot),
    undefined,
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

test("the plugin's other files, its test utilities and the hook itself are refused", () => {
  const scripts = ['test-http-remote.ts', 'weeds.test.ts', 'gardener-hook.ts', 'cli.ts'];

  assert.deepEqual(
    scripts.filter(
      (name) =>
        refusal(bash(`node D:/plugins/tometo/skills/garden/scripts/${name}`, gardener), pluginRoot) === undefined,
    ),
    [],
  );
});

test('find runs in the form the search fallback gives it, and with no other option or action', () => {
  const listing = "find 'src' -not -path '*/node_modules/*' -not -path '*/.git/*' -name '*.ts' -print";
  const others = [
    "find src -name '*.ts' -delete",
    "find src -exec rm '{}' +",
    'find src -fprint out.txt',
    'find src -ok rm',
  ];

  assert.deepEqual(
    [
      refusal(bash(listing, gardener), pluginRoot),
      others.filter((command) => refusal(bash(command, gardener), pluginRoot) === undefined),
    ],
    [undefined, []],
  );
});

test('hook input that does not parse is denied when it names the gardener and passed otherwise', () => {
  assert.deepEqual(
    [hookOutput('{"agent_type":"tometo:gardener",', pluginRoot), hookOutput('{"agent_type":"other",', pluginRoot)],
    [hookOutput(JSON.stringify(bash('', gardener)), pluginRoot), ''],
  );
});

test('run as a hook, the file denies a refused call also when started through a path in other letter case', () => {
  const file = fileURLToPath(new URL('gardener-hook.ts', import.meta.url));
  // On Windows the drive letter's case may differ between the path Claude Code is given and the one on disk.
  const started = process.platform === 'win32' ? file.charAt(0).toLowerCase() + file.slice(1) : file;
  const input = JSON.stringify(bash('git push', gardener));
  const run = spawnSync(process.execPath, [started], { input, encoding: 'utf8' });
  const pluginFolder = fileURLToPath(new URL('../../..', import.meta.url));

  assert.equal(run.stdout, hookOutput(input, pluginFolder));
});

test('run as a hook, the file takes the plugin folder three levels above it as the plugin root', () => {
  const script = fileURLToPath(new URL('weeds.ts', import.meta.url));
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('gardener-hook.ts', import.meta.url))], {
    input: JSON.stringify(bash(`node "${script}" lines`, gardener)),
    encoding: 'utf8',
  });

  assert.equal(run.stdout, '');
});

test('a script path that climbs out of the plugin is refused', () => {
  assert.notEqual(
    refusal(bash('node D:/plugins/tometo/skills/garden/scripts/../../../../../repo/x.ts', gardener), pluginRoot),
    undefined,
  );
});

test('a garden script on another drive, bare node, and node --version with more words are refused', () => {
  const commands = ['node E:/plugins/tometo/skills/garden/scripts/weeds.ts lines', 'node', 'node --version x'];

  assert.deepEqual(
    commands.filter((command) => refusal(bash(command, gardener), pluginRoot) === undefined),
    [],
  );
});
