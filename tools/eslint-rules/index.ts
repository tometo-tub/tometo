import { ruleName as definedOnceName, rule as definedOnce } from './rules/defined-once.ts';
import { ruleName as sharedConsoleSpawnName, rule as sharedConsoleSpawn } from './rules/shared-console-spawn.ts';

export const rules = { [definedOnceName]: definedOnce, [sharedConsoleSpawnName]: sharedConsoleSpawn };
