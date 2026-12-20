import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainModule } from './cli-main.ts';

const gardener = 'tometo:gardener';
// The scripts the garden skill's steps run, as its allowed-tools list them.
const gardenScripts = ['garden', 'census', 'weeds', 'diffs'];
const readingCommands = ['show', 'log', 'ls-tree', 'grep', 'rev-parse'];
const writingOptions = ['output', 'open-files-in-pager', 'ext-diff', 'textconv'];
// The search fallback's file listing (references/search-commands.md); find's other words run, write or delete.
const findPredicates = ['-not', '-path', '-name', '-print'];

const allowed =
  `the garden scripts (node <plugin>/skills/garden/scripts/<${gardenScripts.join('|')}>.ts), node --version, ` +
  `git ${readingCommands.join(', ')} without --${writingOptions.join(', --')} or grep's -O, and find with only ` +
  `${findPredicates.join(' ')}, one command per call, with only letters, digits and _ . / : % = , @ + ^ ~ - outside ` +
  'quotes and no $ or backtick inside double quotes';

// git takes a long option by any unique prefix, and git grep's -O may sit in a cluster of short options (-nO).
function startsProgramOrWrites(subcommand: string, word: string): boolean {
  const long = /^--([^=]+)/.exec(word)?.[1];

  return long === undefined
    ? subcommand === 'grep' && /^-[^-]*O/.test(word)
    : writingOptions.some((option) => option.startsWith(long));
}

// The words bash would pass to one simple command, or undefined when the command holds a character bash could read
// as more than text outside quotes: an operator, a redirection, an expansion, a glob or an escape.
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
      } else if (char === '\\' && '"\\$`'.includes(next)) {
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
    } else if (!/[\w./:%=,@+^~'"-]/.test(char)) {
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

function comparable(path: string): string {
  return posix.normalize(path.replaceAll('\\', '/')).replace(/^[a-z]:/, (drive) => drive.toUpperCase());
}

function isGardenScript(path: string, pluginRoot: string): boolean {
  const script = comparable(path);

  return gardenScripts.some((name) => comparable(`${pluginRoot}/skills/garden/scripts/${name}.ts`) === script);
}

function isAllowed(words: readonly string[], pluginRoot: string): boolean {
  const [program, first] = words;

  switch (program) {
    case 'node': {
      return (
        (words.length === 2 && first === '--version') || (first !== undefined && isGardenScript(first, pluginRoot))
      );
    }
    case 'git': {
      return (
        first !== undefined &&
        readingCommands.includes(first) &&
        !words.some((word) => startsProgramOrWrites(first, word))
      );
    }
    case 'find': {
      return words.every((word) => !word.startsWith('-') || findPredicates.includes(word));
    }
    default: {
      return false;
    }
  }
}

function propertyOf(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined;
}

export function refusal(input: unknown, pluginRoot: string): string | undefined {
  if (propertyOf(input, 'agent_type') !== gardener) {
    return undefined;
  }

  const command = String(propertyOf(propertyOf(input, 'tool_input'), 'command'));
  const words = simpleWords(command);

  return words !== undefined && isAllowed(words, pluginRoot)
    ? undefined
    : `The gardener runs only ${allowed}; refused \`${command}\`.`;
}

function parsed(stdin: string): unknown {
  try {
    return JSON.parse(stdin);
  } catch {
    // A hook that throws lets the call run, so input it cannot read is refused when it may be the gardener's.
    return stdin.includes(gardener) ? { agent_type: gardener, tool_input: { command: '' } } : undefined;
  }
}

export function hookOutput(stdin: string, pluginRoot: string): string {
  const reason = refusal(parsed(stdin), pluginRoot);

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

// Claude Code runs this file as a PreToolUse hook on every Bash call, so it loads only Node.js built-ins.
if (isMainModule(import.meta.url)) {
  process.stdout.write(hookOutput(readFileSync(0, 'utf8'), fileURLToPath(new URL('../../..', import.meta.url))));
}
