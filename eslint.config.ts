import nx from '@nx/eslint-plugin';
import * as jsoncParser from 'jsonc-eslint-parser';
import tseslint from 'typescript-eslint';

const scriptsAndTools = ['plugins/tometo/skills/*/scripts/**/*.ts', 'tools/**/*.ts'];

function owned(name: string, owner: string, job?: string): { name: string; owner: string; message: string } {
  const message =
    job === undefined
      ? `${name} is defined once, in ${owner}: import it instead of redefining it.`
      : `${name} ${job}, in ${owner}: import it, or name a function with another job for that job.`;

  return { name, owner, message };
}

function nameTheJob(name: string, examples: string): { name: string; message: string } {
  return { name, message: `${name} says too little: name the function for the job it does (${examples}).` };
}

// Each name has one definition, in its owner, or none where the name says too little to have one.
const definitions = [
  owned('isRecord', 'plugins/tometo/skills/garden/scripts/log-fields.ts'),
  owned('wholeNumber', 'plugins/tometo/skills/garden/scripts/log-fields.ts'),
  owned('git', 'plugins/tometo/skills/garden/scripts/store-git.ts'),
  owned('censusAt', 'plugins/tometo/skills/garden/scripts/census.ts', 'takes a new census of a revision'),
  owned('configOf', 'plugins/tometo/skills/garden/scripts/store-git.ts', "reads a folder's git config"),
  owned('planted', 'plugins/tometo/skills/garden/scripts/test-garden.ts', 'copies a planted garden for a test'),
  owned('scriptRun', 'plugins/tometo/skills/garden/scripts/test-repo.ts', 'runs a garden script as a process'),
  owned('serve', 'plugins/tometo/skills/garden/scripts/test-serve.ts', 'runs an inline script as a server child'),
  owned(
    'startServer',
    'plugins/tometo/skills/garden/scripts/test-serve.ts',
    'starts a server child and waits for its port',
  ),
  owned('readJson', 'tools/evals/eval-layout.ts', 'reads a JSON file, naming it when it is not JSON'),
  owned('rounded', 'tools/evals/eval-summary.ts', 'rounds a number to the digits it is given'),
  owned('score', 'tools/evals/trigger-improve.ts', 'prints the passed over total of trigger results'),
  nameTheJob('main', 'censusCommand, weedsCommand'),
  nameTheJob('add', 'addCommand, addEvent'),
  nameTheJob('claim', 'claimClass, claimEvent'),
  nameTheJob('close', 'closeCommand, closeEvent'),
  nameTheJob('release', 'releaseCommand, releaseEvent'),
  nameTheJob('list', 'listCommand, arrayOrEmpty'),
  nameTheJob('listed', 'checkedList, resultLines'),
  nameTheJob('field', 'propertyOf, frontmatterValue'),
];

const copies = [
  // The baseline: copies a later tend pass merges into their owner. The list only shrinks.
  { file: 'plugins/tometo/skills/garden/scripts/test-repo.ts', name: 'git' },
  { file: 'tools/hygiene.test.ts', name: 'git' },
  // Kept: the mutate workflow's plan job runs tools/mutate-shards.ts before npm ci, so it imports only Node.js
  // built-ins.
  { file: 'tools/mutate-shards.ts', name: 'git' },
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
      '@nx/workspace-defined-once': ['error', { definitions, copies }],
    },
  },
  {
    files: [
      'plugins/tometo/skills/garden/scripts/log-fields.ts',
      'plugins/tometo/skills/garden/scripts/garden-names.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'ImportDeclaration[importKind!="type"][source.value!="./garden-names.ts"], ImportExpression, ExportAllDeclaration, ExportNamedDeclaration[source]',
          message:
            "log-fields.ts and garden-names.ts import no value but garden-names.ts: the workspace's Nx plugin loads them on every nx command, without the plugin's packages.",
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
