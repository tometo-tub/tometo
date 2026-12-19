// What origin's host says about a shared bed: whether the rules it enforces keep every writer but those it lets bypass
// them from creating or updating the branch tometo/beds/<class>. Only GitHub is asked, through its public API with no
// token.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { sharedBed } from './garden-names.ts';

const githubOrigin = [
  /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/,
  /^git@github\.com:([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/,
  /^ssh:\/\/git@github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/,
];

const githubApi = 'https://api.github.com';

// GitHub lists only the rules in force (a ruleset in evaluate or disabled mode lists none), for a branch that need not
// exist yet. An update rule that allows fetch and merge lets a fork's branch take its upstream's commits.
const branchRules = z.array(
  z.object({
    type: z.string(),
    parameters: z.object({ update_allows_fetch_and_merge: z.boolean().optional() }).optional(),
  }),
);

/**
 * `guarded` when the host restricts both creating and updating the shared bed; `open` when it does not, is not GitHub,
 * could not be asked or gave no list of rules (a private repository answers 404 to a request with no token).
 */
export type BedGuard = 'guarded' | 'open';

function rulesUrl(originUrl: string, bedClass: string, apiBase: string): string | undefined {
  const [, owner, repo] = githubOrigin.map((pattern) => pattern.exec(originUrl)).find((match) => match !== null) ?? [];

  return owner === undefined || repo === undefined || repo === '.' || repo === '..'
    ? undefined
    : `${apiBase}/repos/${owner}/${repo}/rules/branches/${sharedBed(bedClass)}`;
}

/** How origin's host guards the class's shared bed. */
export function sharedBedGuard(
  originUrl: string,
  bedClass: string,
  ask: (url: string) => unknown = askHost,
  apiBase: string = githubApi,
): BedGuard {
  const url = rulesUrl(originUrl, bedClass, apiBase);

  if (url === undefined) {
    return 'open';
  }

  const rules = branchRules.safeParse(ask(url));

  if (!rules.success) {
    return 'open';
  }

  const restricts = (type: string): boolean =>
    rules.data.some((rule) => rule.type === type && rule.parameters?.update_allows_fetch_and_merge !== true);

  return restricts('update') && restricts('creation') ? 'guarded' : 'open';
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
