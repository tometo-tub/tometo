import { readFileSync, realpathSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const readingCommands = new Set(['show', 'log', 'ls-tree', 'grep']);
const writingOptions = ['output', 'open-files-in-pager', 'ext-diff', 'textconv'];

// git takes a long option by any unique prefix, and -O may sit in a cluster of short options (-nO).
function startsProgramOrWrites(word: string): boolean {
  const long = /^--([^=]+)/.exec(word)?.[1];

  return long === undefined ? /^-[^-]*O/.test(word) : writingOptions.some((option) => option.startsWith(long));
}

// The words bash would pass to one simple command, or undefined when the command holds anything bash would treat as
// more than words: an operator, a redirection, a subshell, an expansion or an escape.
function simpleWords(command: string): string[] | undefined {
  const words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: string | undefined;

  for (let index = 0; index < command.length; index++) {
    const char = command.charAt(index);

    if (quote === "'") {
      if (char === "'") {
        quote = undefined;
      } else {
        word += char;
      }
    } else if (quote === '"') {
      const next = command.charAt(index + 1);

      if (char === '"') {
        quote = undefined;
      } else if (char === '$' || char === '`') {
        return undefined;
      } else if (char === '\\' && next !== '' && '"\\$`'.includes(next)) {
        word += next;
        index++;
      } else {
        word += char;
      }
    } else if (char === ' ' || char === '\t') {
      if (inWord) {
        words.push(word);
        word = '';
        inWord = false;
      }
    } else if (/[;&|<>()$`\\\r\n]/.test(char)) {
      return undefined;
    } else {
      inWord = true;

      if (char === "'" || char === '"') {
        quote = char;
      } else {
        word += char;
      }
    }
  }

  if (quote !== undefined) {
    return undefined;
  }

  return inWord ? [...words, word] : words;
}

export function hookOutput(stdin: string, pluginRoot: string): string {
  const reason = refusal(JSON.parse(stdin), pluginRoot);

  return reason === undefined
    ? ''
    : JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: reason,
        },
      });
}

function comparable(path: string): string {
  return posix
    .normalize(path.replaceAll('\\', '/'))
    .replace(/^[a-z]:/, (drive) => drive.toUpperCase())
    .replace(/\/$/, '');
}

function isPluginScript(path: string, pluginRoot: string): boolean {
  const script = comparable(path);
  const root = comparable(pluginRoot);

  return script.startsWith(root) && /^\/skills\/[^/]+\/scripts\/[^/]+\.ts$/.test(script.slice(root.length));
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null && key in value ? Reflect.get(value, key) : undefined;
}

export function refusal(input: unknown, pluginRoot: string): string | undefined {
  if (field(input, 'agent_type') !== 'tometo:gardener') {
    return undefined;
  }

  const command = String(field(field(input, 'tool_input'), 'command'));
  const words = simpleWords(command);

  if (words === undefined) {
    return `The gardener runs one command at a time, with no ; & | < > ( ) \\, newline, $ or backtick outside quotes (and no $ or backtick in double quotes); refused \`${command}\`.`;
  }

  const [program, script] = words;

  if (program === 'node' && script !== undefined && isPluginScript(script, pluginRoot)) {
    return undefined;
  }

  if (
    command === 'node --version' ||
    (program === 'git' && readingCommands.has(script ?? '') && !words.slice(2).some(startsProgramOrWrites))
  ) {
    return undefined;
  }

  return `The gardener runs only the plugin's scripts (node <plugin>/skills/<skill>/scripts/<script>.ts), node --version, and git show, log, ls-tree or grep without --output, -O, --open-files-in-pager, --ext-diff or --textconv; refused \`${command}\`.`;
}

// Claude Code runs this file as a PreToolUse hook on every Bash call, so it imports nothing it can do without.
if (process.argv[1] !== undefined && realpathSync.native(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(hookOutput(readFileSync(0, 'utf8'), fileURLToPath(new URL('../../..', import.meta.url))));
}
