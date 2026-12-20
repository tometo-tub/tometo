// The claim of a class: `weeds.ts claim`, which takes and shares one, and the check that bed and close-class make that
// this clone holds it.
import { claimRefusal, planClaim, releasesOfClaim, replay } from './log.ts';
import type { ClaimEvent, ClaimPlan } from './log.ts';
import { reasonOf } from './cli.ts';
import type { Io } from './cli.ts';
import { escapeUnprintable } from './log-fields.ts';
import { configValue } from './store-git.ts';
import { append, readLog } from './store-log.ts';
import type { Clone } from './store-log.ts';
import { isShared, sync, syncTries } from './store-sync.ts';
import type { SyncResult, SyncSeams } from './store-sync.ts';
import { eventsReportingSkipped, reportSyncNotes } from './weeds-report.ts';

export function claimRefusalLine(clone: Clone, weedClass: string, pre: SyncResult, now: Date): string | undefined {
  if (!isShared(pre)) {
    return `cannot check the claim of ${weedClass}: ${pre.state}${reasonOf(pre)}`;
  }

  const refusal = claimRefusal(replay(readLog(clone).events, now), weedClass, clone.writer);

  switch (refusal?.kind) {
    case undefined: {
      return undefined;
    }
    case 'unclaimed': {
      return `this clone holds no claim of ${weedClass}; run weeds claim --class ${weedClass}`;
    }
    case 'held': {
      return claimedByLine(refusal.owner);
    }
  }
}

export function claimedByLine(owner: ClaimEvent): string {
  return `${owner.class} is claimed by ${owner.holder} until ${owner.until}`;
}

function holderOf(clone: Clone): string {
  return escapeUnprintable(configValue(clone.path, 'tometo.name') ?? `writer ${clone.writer.slice(0, 8)}`);
}

function takenLine(owner: ClaimEvent): string {
  return `taken ${owner.class} by ${owner.holder} until ${owner.until}\n`;
}

function claimRefusalOut(planned: Exclude<ClaimPlan, { readonly said: 'claimed' }>): string {
  switch (planned.said) {
    case 'taken': {
      return takenLine(planned.claim);
    }
    case 'nothing open': {
      return `nothing open for ${planned.class}\n`;
    }
    case 'nothing ready': {
      return 'nothing ready to tend\n';
    }
  }
}

const claimRounds = 3;

/** Claims `wanted`, or the first ready class when it is null, and shares the claim; returns the exit code. */
export function claimClass(io: Io, clone: Clone, wanted: string | null, now: Date, seams: SyncSeams): number {
  reportSyncNotes(io, 'claim', sync(clone, { ...seams, attempts: syncTries.quick }, now));

  // Stryker disable MuirProteusJsNumericLiteral: a round tries again only while left > 1, which 1 and 0 both fail
  const rounds = { holder: holderOf(clone), left: wanted === null ? claimRounds : 1 };
  // Stryker restore MuirProteusJsNumericLiteral

  return claimRound(io, clone, wanted, now, seams, rounds);
}

/** One try at the claim; when another clone's claim of the class won the sync, tries again while rounds are left. */
function claimRound(
  io: Io,
  clone: Clone,
  wanted: string | null,
  now: Date,
  seams: SyncSeams,
  { holder, left }: { readonly holder: string; readonly left: number },
): number {
  const planned = append(
    clone,
    (replica) => planClaim(eventsReportingSkipped(io, replica), wanted, clone.writer, holder, now),
    now,
  );

  if (planned.said !== 'claimed') {
    io.out(claimRefusalOut(planned));

    return 1;
  }

  const shared = sync(clone, { ...seams, attempts: syncTries.sharing }, now);

  if (!isShared(shared)) {
    append(clone, (replica) => ({ drafts: releasesOfClaim(replica.events, planned.drafts[0]) }), now);
    const pending = isShared(sync(clone, { ...seams, attempts: syncTries.quick }, now)) ? '' : '; release pending';
    io.out(`cannot claim ${planned.class}: ${shared.state}${reasonOf(shared)}${pending}\n`);

    return 1;
  }

  const owner = replay(readLog(clone).events, now).claims.get(planned.class);

  if (owner?.writer === clone.writer) {
    io.out(`claimed ${owner.class} until ${owner.until}\n`);

    return 0;
  }

  if (left > 1) {
    return claimRound(io, clone, wanted, now, seams, { holder, left: left - 1 });
  }

  // Stryker disable next-line ConditionalExpression: a claim that synced always has an owner, its own or another's
  if (owner !== undefined) {
    io.out(takenLine(owner));
  }

  return 1;
}
