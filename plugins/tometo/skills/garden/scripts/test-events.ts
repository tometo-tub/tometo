import { weedId } from './log.ts';
import type { AddEvent, ClaimEvent, CloseEvent, ReleaseEvent, TendedClose } from './log.ts';

export const eventsNow = new Date('2026-11-11T12:00:00.000Z');
export const at = '2026-11-11T10:00:00.000Z';
export const later = '2026-11-11T16:00:00.000Z';

export function claimEvent(
  uuid: string,
  clock: number,
  writer: string,
  until = later,
  weedClass = 'any-type',
): ClaimEvent {
  return { op: 'claim', uuid, clock, at, class: weedClass, writer, holder: `${writer} on host`, until };
}

export function releaseEvent(uuid: string, clock: number, claimed: string, weedClass = 'any-type'): ReleaseEvent {
  return { op: 'release', uuid, clock, at, class: weedClass, claim: claimed };
}

export function addEvent(uuid: string, clock: number, id: string, fields: Partial<AddEvent> = {}): AddEvent {
  return {
    op: 'add',
    uuid,
    clock,
    at,
    id,
    class: 'any-type',
    where: `src/${id}.ts:1`,
    source: 'census:any-type',
    note: '',
    layer: null,
    sawCloses: [],
    sawTend: null,
    ...fields,
  };
}

export function storedAdd(uuid: string, clock: number, fields: Partial<Omit<AddEvent, 'id'>> = {}): AddEvent {
  const event = addEvent(uuid, clock, '', { where: 'src/x.ts:1', ...fields });

  return { ...event, id: weedId(event.class, event.where, event.source) };
}

export function closeEvent(
  uuid: string,
  clock: number,
  ids: readonly string[],
  kind: 'one-off' | 'kept',
  weedClass = 'any-type',
): CloseEvent {
  return { op: 'close', uuid, clock, at, ids, class: weedClass, kind, by: 'generated code', check: null };
}

export function tend(uuid: string, clock: number, ids: readonly string[], weedClass = 'any-type'): TendedClose {
  return {
    op: 'close',
    uuid,
    clock,
    at,
    ids,
    class: weedClass,
    kind: 'tended',
    by: `tometo/${weedClass}@1a2b3c4`,
    check: 'eslint.config.mjs',
  };
}
