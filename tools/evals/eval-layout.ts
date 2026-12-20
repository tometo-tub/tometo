// The eval iteration folder and the files that describe it, read and named in one place:
//
//   <iteration>/iteration.json                      configs (name -> {plugin, commit, text}), models, runs
//   <iteration>/eval-<case>-<model>/eval_metadata.json
//   <iteration>/eval-<case>-<model>/<config>/run-<k>/outputs/result.json, grading.json, timing.json
//
// Repository-only; nothing here ships with the plugin.
import { existsSync, globSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { isRecord } from '../../plugins/tometo/skills/garden/scripts/log-fields.ts';

export interface Iteration {
  readonly configs: Readonly<Record<string, string>>;
  readonly models: readonly string[];
  readonly runs: number;
}

export function readJson(path: string): unknown {
  const text = readFileSync(path, 'utf8');

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${path} is not JSON`, { cause: error });
  }
}

// An environment variable an eval script's command line needs; each script's header says what it holds.
export function required(name: string): string {
  const value = process.env[name];

  if (value === undefined || value === '') {
    throw new Error(`${name} is not set; see the header of the script you ran`);
  }

  return value;
}

// Each configuration's plugin folder, absolute, in the order iteration.json names them: the first is the one under
// test, the second its baseline.
export function readIteration(iterationDir: string): Iteration {
  const file = `${iterationDir}/iteration.json`;
  const parsed = readJson(file);
  const configs = isRecord(parsed) && isRecord(parsed['configs']) ? Object.entries(parsed['configs']) : [];
  const plugins = configs.flatMap(([name, config]) =>
    isRecord(config) && typeof config['plugin'] === 'string'
      ? [[name, resolve(config['plugin']).replaceAll('\\', '/')] as const]
      : [],
  );
  const models = isRecord(parsed) && Array.isArray(parsed['models']) ? parsed['models'] : [];
  const runs = isRecord(parsed) ? parsed['runs'] : undefined;

  if (
    plugins.length === 0 ||
    plugins.length !== configs.length ||
    models.length === 0 ||
    !models.every((model) => typeof model === 'string') ||
    typeof runs !== 'number'
  ) {
    throw new Error(`${file} needs configs (name -> {plugin}), models and runs`);
  }

  return { configs: Object.fromEntries(plugins), models, runs };
}

export interface Assertion {
  readonly text: string;
  readonly check?: string;
}

export function isAssertion(value: unknown): value is Assertion {
  return (
    isRecord(value) &&
    typeof value['text'] === 'string' &&
    (value['check'] === undefined || typeof value['check'] === 'string')
  );
}

export function evalFolder(iterationDir: string, evalCase: string, model: string): string {
  return `${iterationDir}/eval-${evalCase}-${model}`;
}

export function runFolder(iterationDir: string, evalCase: string, model: string, config: string, run: number): string {
  return `${evalFolder(iterationDir, evalCase, model)}/${config}/run-${String(run)}`;
}

// The garden clone a plugin from before the garden moved into the repository plants beside the sample; an
// iteration that compares against such a plugin still has one.
export function olderGardenClone(sample: string): string {
  return `${sample}.garden`;
}

export interface GardenLayout {
  // Where the census patterns file goes.
  readonly patternsFolder: string;
  // The folders a run's session must reach besides the sample.
  readonly addDirs: readonly string[];
}

// The garden of that older clone when the sample has one, else the sample's own repository.
export function gardenLayout(sample: string): GardenLayout {
  const older = olderGardenClone(sample);

  return existsSync(older)
    ? { patternsFolder: `${older}/.garden`, addDirs: [older] }
    : { patternsFolder: `${sample}/.tometo`, addDirs: [] };
}

// A run folder's eval folder, two levels up.
export function evalFolderOf(runDir: string): string {
  return resolve(runDir, '..', '..');
}

export interface GradedRunFolder {
  readonly evalName: string;
  readonly config: string;
  readonly run: number;
  readonly runDir: string;
}

// Every run folder of the iteration that holds a grading.json, in path order.
export function gradedRuns(iterationDir: string): GradedRunFolder[] {
  return globSync(join('eval-*', '*', 'run-*', 'grading.json'), { cwd: iterationDir })
    .sort()
    .map((path) => {
      const [evalName = '', config = '', run = ''] = path.split(sep);

      return {
        evalName,
        config,
        run: Number(run.replace('run-', '')),
        runDir: join(iterationDir, evalName, config, run),
      };
    });
}
