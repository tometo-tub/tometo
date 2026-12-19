// What origin's host says about a shared bed: whether a rule it enforces restricts who updates the branch
// tometo/beds/<class>. Only GitHub is asked, through its public API with no token; any failure to ask reads as no rule.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { sharedBed } from './garden-names.ts';

const githubOrigin = [
  /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/,
  /^git@github\.com:([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/,
  /^ssh:\/\/git@github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/,
];

// GitHub lists only the rules in force (a ruleset in evaluate or disabled mode lists none), for a branch that need not
// exist yet.
const branchRules = z.array(z.object({ type: z.string() }));

function rulesUrl(originUrl: string, bedClass: string): string | undefined {
  const [, owner, repo] = githubOrigin.map((pattern) => pattern.exec(originUrl)).find((match) => match !== null) ?? [];

  return owner === undefined || repo === undefined || repo === '.' || repo === '..'
    ? undefined
    : `https://api.github.com/repos/${owner}/${repo}/rules/branches/${sharedBed(bedClass)}`;
}

/** Whether origin's host enforces a rule that restricts updates to the class's shared bed. */
export function bedUpdatesRestricted(
  originUrl: string,
  bedClass: string,
  ask: (url: string) => unknown = askHost,
): boolean {
  const url = rulesUrl(originUrl, bedClass);

  if (url === undefined) {
    return false;
  }

  const rules = branchRules.safeParse(ask(url));

  return rules.success && rules.data.some(({ type }) => type === 'update');
}

const askScript = fileURLToPath(new URL('./garden-host-ask.ts', import.meta.url));

// The answer's JSON, or undefined when the host could not be asked or did not answer 200 within the time.
function askHost(url: string): unknown {
  const asked = spawnSync(process.execPath, [askScript, url], { encoding: 'utf8', timeout: 20_000 });

  if (asked.status !== 0) {
    return undefined;
  }

  try {
    return JSON.parse(asked.stdout);
  } catch {
    return undefined;
  }
}
