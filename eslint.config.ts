import nx from '@nx/eslint-plugin';
import * as jsoncParser from 'jsonc-eslint-parser';
import tseslint from 'typescript-eslint';

const scriptsAndTools = ['plugins/tometo/skills/*/scripts/**/*.ts', 'tools/**/*.ts'];
const scripts = 'plugins/tometo/skills/garden/scripts';

interface DefinedOnce {
  readonly name: string;
  readonly owner?: string;
  readonly message: string;
}

function shared(name: string, owner: string): DefinedOnce {
  return {
    name,
    owner: `${scripts}/${owner}`,
    message: `${name} is defined once, in garden/scripts/${owner}: import it instead of redefining it.`,
  };
}

function ownedJob(name: string, owner: string, job: string): DefinedOnce {
  return {
    name,
    owner: owner.startsWith('tools/') ? owner : `${scripts}/${owner}`,
    message: `${name} ${job} in ${owner}: import that one, or name a function that does another job for its job.`,
  };
}

function nameTheJob(name: string, examples: string): DefinedOnce {
  return { name, message: `${name} says too little: name the function for the job it does (${examples}).` };
}

// Each name has one definition, in its owner, or none where the name says too little to have one.
const definedOnce: readonly DefinedOnce[] = [
  shared('isRecord', 'log-fields.ts'),
  shared('wholeNumber', 'log-fields.ts'),
  shared('git', 'store-git.ts'),
  ownedJob('censusAt', 'census.ts', 'takes a new census of a revision'),
  ownedJob('configOf', 'store-git.ts', "reads a folder's git config"),
  ownedJob('planted', 'test-garden.ts', 'copies a planted garden repository for a test'),
  ownedJob('scriptRun', 'test-repo.ts', 'runs a garden script as a process'),
  ownedJob('serve', 'test-serve.ts', 'starts a server child and waits for its port'),
  ownedJob('readJson', 'tools/evals/eval-layout.ts', 'reads a JSON file, naming it when it is not JSON'),
  ownedJob('rounded', 'tools/evals/eval-summary.ts', 'rounds a number to the digits it is given'),
  ownedJob('score', 'tools/evals/trigger-improve.ts', 'prints the passed over total of trigger results'),
  nameTheJob('main', 'censusCommand, weedsCommand'),
  nameTheJob('add', 'addCommand, addEvent'),
  nameTheJob('claim', 'claimClass, claimEvent'),
  nameTheJob('close', 'closeCommand, closeEvent'),
  nameTheJob('release', 'releaseCommand, releaseEvent'),
  nameTheJob('list', 'listCommand, arrayOrEmpty'),
  nameTheJob('listed', 'checkedList, resultLines'),
  nameTheJob('field', 'propertyOf, frontmatterValue'),
];

// Copies of a defined-once name that a later tend pass merges into its owner, here of git, which
// plugins/tometo/skills/garden/scripts/store-git.ts owns. The list only shrinks.
const definedOnceBaseline: readonly { readonly file: string; readonly name: string }[] = [
  { file: 'plugins/tometo/skills/garden/scripts/test-repo.ts', name: 'git' },
  { file: 'tools/hygiene.test.ts', name: 'git' },
];

// Copies that cannot import their owner, each for the reason its file gives.
const definedOnceKept: readonly { readonly file: string; readonly name: string }[] = [
  // tools/mutate-shards.ts: the plan job runs it before npm ci, so it imports only Node.js built-ins.
  { file: 'tools/mutate-shards.ts', name: 'git' },
];

if (definedOnceBaseline.length > 2) {
  throw new Error('the defined-once baseline only shrinks: import the owner instead of adding a copy to it');
}

const noValueImportFiles = [`${scripts}/log-fields.ts`, `${scripts}/garden-names.ts`];

const noValueImport = {
  selector:
    'ImportDeclaration[importKind!="type"][source.value!="./garden-names.ts"], ImportExpression, ExportAllDeclaration, ExportNamedDeclaration[source]',
  message:
    "log-fields.ts and garden-names.ts import no value but garden-names.ts: the workspace's Nx plugin loads them on every nx command, without the plugin's packages.",
};

// The selectors of one file, or of every file without a block of its own when file is undefined.
function restrictedSyntax(file?: string): ['error', ...{ selector: string; message: string }[]] {
  const definitions = definedOnce
    .filter(
      ({ name, owner }) =>
        (file === undefined || owner !== file) &&
        ![...definedOnceBaseline, ...definedOnceKept].some((copy) => copy.file === file && copy.name === name),
    )
    .map(({ name, message }) => ({
      // A module's own functions, which other modules import or copy; a closure inside a function is neither.
      selector: ['Program', 'Program > ExportNamedDeclaration']
        .flatMap((scope) => [
          `${scope} > FunctionDeclaration[id.name="${name}"]`,
          `${scope} > VariableDeclaration > VariableDeclarator[init.type=/FunctionExpression$/][id.name="${name}"]`,
        ])
        .join(', '),
      message,
    }));

  return ['error', ...definitions, ...(file !== undefined && noValueImportFiles.includes(file) ? [noValueImport] : [])];
}

const ownFiles = [
  ...new Set([
    ...definedOnce.flatMap(({ owner }) => (owner === undefined ? [] : [owner])),
    ...[...definedOnceBaseline, ...definedOnceKept].map(({ file }) => file),
    ...noValueImportFiles,
  ]),
];

export default tseslint.config(
  { ignores: ['node_modules/**', '.claude/worktrees/**', '.scratch/**', '.stryker-tmp/**', 'reports/**'] },
  {
    files: scriptsAndTools,
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    plugins: { '@nx': nx },
    rules: {
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/no-floating-promises': [
        'error',
        {
          allowForKnownSafeCalls: [
            { from: 'package', name: ['describe', 'it', 'suite', 'test'], package: 'node:test' },
          ],
        },
      ],
      '@nx/workspace-shared-console-spawn': 'error',
    },
  },
  {
    files: scriptsAndTools,
    ignores: ownFiles,
    rules: { 'no-restricted-syntax': restrictedSyntax() },
  },
  ...ownFiles.map((file) => ({ files: [file], rules: { 'no-restricted-syntax': restrictedSyntax(file) } })),
  {
    files: scriptsAndTools,
    ignores: [`${scripts}/cli.ts`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '(^|/)cli\\.ts$',
              importNames: ['commandFailed'],
              message:
                'Run a command through runCommand or runAsyncCommand in cli.ts, which catch its error and set its exit code.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['plugins/*/package.json'],
    languageOptions: { parser: jsoncParser },
    plugins: { '@nx': nx },
    rules: {
      '@nx/dependency-checks': [
        'error',
        // The rule skips a project that has none of these targets.
        { buildTargets: ['lint'], ignoredFiles: ['{projectRoot}/**/*.test.ts', '{projectRoot}/**/test-*.ts'] },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'JSONProperty[key.value=/^(dependencies|optionalDependencies|peerDependencies)$/] > JSONObjectExpression > JSONProperty > JSONLiteral.value[value!=/^\\d+\\.\\d+\\.\\d+(-[\\w.-]+)?$/]',
          message: 'Pin the exact version (npm install --save-exact): the plugin ships the version its lockfile holds.',
        },
      ],
    },
  },
);
