// The mutation groups: which files each project mutates as code and as test code, the specs a run starts, and the
// Stryker config, reports and thresholds of each run. The four Stryker configs (through stryker.base.mjs), the shard
// planner (tools/mutate-shards.ts) and the Nx plugin's mutate-<name> targets all read it. Repository-only; nothing here
// ships with the plugin. The mutate workflow's plan job loads it before npm ci, so it imports only Node.js built-ins.
import { globSync } from 'node:fs';
import { posix } from 'node:path';

export type Project = 'tometo' | 'tools';
export type Kind = 'code' | 'test-code';

interface ProjectRules {
  // The folder of the modules the project mutates.
  readonly folder: string;
  // A plugin script's group takes every module of its name before the first hyphen and starts every spec named the
  // same way (<name>.test.ts, <name>-*.test.ts); an eval module is a group of its own, and every eval spec runs for it.
  readonly groupsByPrefix: boolean;
  readonly configs: Readonly<Record<Kind, string>>;
  readonly tsconfigFile: string;
  readonly reportPrefix: string;
  readonly thresholds: { readonly high: number; readonly low: number; readonly break: number | null };
}

const projects: Readonly<Record<Project, ProjectRules>> = {
  tometo: {
    folder: 'plugins/tometo/skills/*/scripts',
    groupsByPrefix: true,
    configs: { code: 'stryker.config.mjs', 'test-code': 'stryker.test-code.config.mjs' },
    tsconfigFile: 'plugins/tometo/tsconfig.json',
    reportPrefix: '',
    thresholds: { high: 100, low: 100, break: 100 },
  },
  tools: {
    folder: 'tools/evals',
    groupsByPrefix: false,
    configs: { code: 'tools/stryker.config.mjs', 'test-code': 'tools/stryker.test-code.config.mjs' },
    tsconfigFile: 'tools/tsconfig.json',
    reportPrefix: 'tools-evals-',
    thresholds: { high: 100, low: 90, break: null },
  },
};

const projectNames: readonly Project[] = ['tometo', 'tools'];

export const strykerConfigs: readonly string[] = projectNames.flatMap((name) => Object.values(projects[name].configs));

export function strykerConfigOf(project: Project, kind: Kind): string {
  return projects[project].configs[kind];
}

function beforeHyphen(module: string): string {
  return module.split('-')[0] ?? module;
}

// A plugin script's group by its file name; a spec, a test utility or a file that is no module is no script.
export function scriptGroup(file: string): string | undefined {
  return file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.startsWith('test-')
    ? beforeHyphen(posix.basename(file, '.ts'))
    : undefined;
}

// A script or eval module is mutated as code, a spec as test code; test utilities and data are never mutated. A plugin
// script's group is named by scriptGroup; an eval module and a spec are groups of their own, so a test-code run runs
// only the spec it mutates.
export function groupOf(
  path: string,
): { readonly project: Project; readonly mutate: string; readonly kind: Kind } | undefined {
  const file = posix.basename(path);
  const project = projectNames.find((name) => posix.matchesGlob(path, `${projects[name].folder}/*.ts`));

  if (project === undefined || file.startsWith('test-')) {
    return undefined;
  }

  const kind = file.endsWith('.test.ts') ? 'test-code' : 'code';
  const module = posix.basename(posix.basename(file, '.ts'), '.test');

  return { project, mutate: projects[project].groupsByPrefix && kind === 'code' ? beforeHyphen(module) : module, kind };
}

function codeGlobs(
  project: Project,
  selected: string,
): {
  readonly mutated: readonly string[];
  readonly notMutated: readonly string[];
  readonly testFiles: readonly string[];
} {
  const { folder, groupsByPrefix } = projects[project];

  // A group's specs are named as its modules are, so the garden group does not start gardener-*.test.ts.
  return {
    mutated: groupsByPrefix ? [`${folder}/${selected}.ts`, `${folder}/${selected}-*.ts`] : [`${folder}/${selected}.ts`],
    notMutated: [`${folder}/*.test.ts`, `${folder}/test-*.ts`],
    testFiles: groupsByPrefix
      ? [`${folder}/${selected}.test.ts`, `${folder}/${selected}-*.test.ts`]
      : [`${folder}/*.test.ts`],
  };
}

// Whether Stryker starts the spec at path for a code group.
export function runsSpec(project: Project, mutate: string, path: string): boolean {
  return codeGlobs(project, mutate).testFiles.some((glob) => posix.matchesGlob(path, glob));
}

export interface StrykerRun {
  readonly muirSirynNodeTest: { readonly testFiles: readonly string[] };
  readonly incrementalFile: string;
  readonly tsconfigFile: string;
  readonly htmlReporter: { readonly fileName: string };
  readonly thresholds: ProjectRules['thresholds'];
  readonly mutate: readonly string[];
}

// The options of a Stryker run over the group MUTATE names (unset, every group of the project and kind), apart from
// the shared ones and the mutators. A run with no mutants passes its threshold, so a MUTATE that names no group fails.
export function strykerRun(project: Project, kind: Kind, selected = '*', cwd = process.cwd()): StrykerRun {
  const { folder, tsconfigFile, reportPrefix, thresholds } = projects[project];
  const spec = `${folder}/${selected}.test.ts`;
  const { mutated, notMutated, testFiles } =
    kind === 'code' ? codeGlobs(project, selected) : { mutated: [spec], notMutated: [], testFiles: [spec] };

  if (globSync(mutated, { cwd, exclude: notMutated }).length === 0) {
    throw new Error(`MUTATE=${selected} names no ${kind === 'code' ? 'module' : 'spec'} in ${folder}`);
  }

  const name = `${reportPrefix}${selected === '*' ? 'all' : selected}${kind === 'code' ? '' : '.test-code'}`;

  return {
    muirSirynNodeTest: { testFiles },
    incrementalFile: `reports/stryker-incremental/${name}.json`,
    tsconfigFile,
    htmlReporter: { fileName: `reports/mutation/${name}.html` },
    thresholds,
    mutate: [...mutated, ...notMutated.map((glob) => `!${glob}`)],
  };
}
