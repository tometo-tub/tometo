// Run: node --test log.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupWeeds, maxClockOf, replay, stamp, weedId } from './log.ts';
import type { Garden, OpenWeed, TendedClose } from './log.ts';
import { addEvent, at, claimEvent, closeEvent, eventsNow as now, releaseEvent, tend } from './test-events.ts';

function statuses(garden: Garden, ids: readonly string[]): Record<string, string | undefined> {
  return Object.fromEntries(
    ids.map((id) => {
      const status = garden.statusOf(id);

      if (status?.state === 'open') {
        return [id, status.weed.regrownAfter === null ? 'added' : 'regrown'];
      }

      return [id, status === undefined ? undefined : `closed:${status.kind}`];
    }),
  );
}

test("a closed weed's status comes from the close of its own class, with weeds of other classes added before it", () => {
  const garden = replay(
    [
      addEvent('a1', 1, 'w1', { class: 'todo-marker' }),
      addEvent('a2', 2, 'w2'),
      closeEvent('c1', 3, ['w2'], 'one-off'),
    ],
    now,
  );

  assert.deepEqual(statuses(garden, ['w2']), { w2: 'closed:one-off' });
});

test('ids depend on class, place and source', () => {
  assert.notEqual(weedId('a', 'f:1', 'commit:1'), weedId('a', 'f:1', 'commit:2'));
  assert.equal(weedId('a', 'f:1', 'commit:1'), weedId('a', 'f:1', 'commit:1'));
});

test('a weed id is ten hex characters', () => {
  assert.match(weedId('any-type', 'src/a.ts:1', 'census:any-type'), /^[0-9a-f]{10}$/);
});

test('an empty log has no open weeds', () => {
  const garden = replay([], now);

  assert.deepEqual(garden.open, []);
});

test('a weed added once is open and added, not regrown', () => {
  const garden = replay([addEvent('u1', 1, 'x')], now);

  assert.deepEqual(statuses(garden, ['x']), { x: 'added' });
});

test('spike 1, scenario 1: the same weed found by two writers is one open weed', () => {
  const garden = replay([addEvent('a1', 1, 'x'), addEvent('b1', 1, 'x')], now);

  assert.deepEqual(
    garden.open.map((weed) => weed.id),
    ['x'],
  );
});

test('spike 1, scenario 2: a close beside a concurrent add of the same weed leaves it closed', () => {
  const writerA = [addEvent('a1', 1, 'x'), closeEvent('a2', 2, ['x'], 'one-off')];
  const writerB = [
    addEvent('b1', 1, 'y0', { class: 'other' }),
    addEvent('b2', 2, 'y1', { class: 'other' }),
    addEvent('b3', 3, 'y2', { class: 'other' }),
    closeEvent('b4', 4, ['y0'], 'one-off', 'other'),
    closeEvent('b5', 5, ['y1'], 'one-off', 'other'),
    closeEvent('b6', 6, ['y2'], 'one-off', 'other'),
    addEvent('b7', 7, 'x'),
  ];

  const garden = replay([...writerA, ...writerB], now);

  assert.deepEqual(statuses(garden, ['x']), { x: 'closed:one-off' });
});

test('spike 1, scenario 3: a weed that comes back after a close its writer saw is open again', () => {
  const garden = replay(
    [addEvent('a1', 1, 'x'), closeEvent('a2', 2, ['x'], 'one-off'), addEvent('b3', 3, 'x', { sawCloses: ['a2'] })],
    now,
  );

  assert.deepEqual(statuses(garden, ['x']), { x: 'added' });
});

test('spike 1, scenario 5: a weed added after a tend pass its writer saw is regrown, naming that tend close', () => {
  const tended = tend('a2', 2, ['a']);

  const garden = replay([addEvent('a1', 1, 'a'), tended, addEvent('b3', 3, 'b', { sawTend: 'a2' })], now);

  assert.deepEqual(statuses(garden, ['a', 'b']), { a: 'closed:tended', b: 'regrown' });
  assert.equal(garden.open[0]?.regrownAfter, tended);
});

test('a weed whose add names a close that is not a tend pass as its seen tend is added, not regrown', () => {
  const garden = replay(
    [addEvent('a1', 1, 'a'), closeEvent('a2', 2, ['a'], 'one-off'), addEvent('b3', 3, 'b', { sawTend: 'a2' })],
    now,
  );

  assert.deepEqual(statuses(garden, ['b']), { b: 'added' });
});

test('spike 1, scenario 4: a weed added beside a concurrent tend pass of its class is added, not regrown', () => {
  const writerA = [addEvent('a1', 1, 'a'), tend('a2', 2, ['a'])];
  const writerB = [
    addEvent('b1', 1, 'p0', { class: 'other' }),
    closeEvent('b2', 2, ['p0'], 'one-off', 'other'),
    addEvent('b3', 3, 'p1', { class: 'other', sawCloses: [] }),
    closeEvent('b4', 4, ['p1'], 'one-off', 'other'),
    addEvent('b5', 5, 'b'),
  ];

  const garden = replay([...writerA, ...writerB], now);

  assert.deepEqual(statuses(garden, ['a', 'b']), { a: 'closed:tended', b: 'added' });
});

test('spike 1, scenario 6: a keep beside a concurrent add of the same weed leaves it kept', () => {
  const writerA = [addEvent('a1', 1, 'x'), closeEvent('a2', 2, ['x'], 'kept')];
  const writerB = [
    addEvent('b1', 1, 'q', { class: 'other' }),
    closeEvent('b2', 2, ['q'], 'one-off', 'other'),
    addEvent('b3', 3, 'q2', { class: 'other' }),
    closeEvent('b4', 4, ['q2'], 'one-off', 'other'),
    addEvent('b5', 5, 'x'),
  ];

  const garden = replay([...writerA, ...writerB], now);

  assert.deepEqual(statuses(garden, ['x']), { x: 'closed:kept' });
});

test('spike 1, scenario 7: two writers closing the same weed leave it closed', () => {
  const garden = replay(
    [addEvent('a1', 1, 'x'), closeEvent('a2', 2, ['x'], 'one-off'), closeEvent('b2', 2, ['x'], 'one-off')],
    now,
  );

  assert.deepEqual(statuses(garden, ['x']), { x: 'closed:one-off' });
});

test('a close of another class leaves a weed open, though it names the weed', () => {
  const garden = replay([addEvent('a1', 1, 'x'), closeEvent('c1', 2, ['x'], 'one-off', 'other')], now);

  assert.deepEqual(statuses(garden, ['x']), { x: 'added' });
});

test('a closed weed takes the kind of its latest close of its own class, not of a later close of another class', () => {
  const garden = replay(
    [addEvent('a1', 1, 'x'), tend('a2', 2, ['x']), closeEvent('c1', 3, ['x'], 'kept', 'other')],
    now,
  );

  assert.deepEqual(statuses(garden, ['x']), { x: 'closed:tended' });
});

test('a closed weed takes the kind of its latest close by clock, then uuid, in whatever order the events arrive', () => {
  const events = [addEvent('a1', 1, 'x'), closeEvent('b2', 2, ['x'], 'kept'), closeEvent('a2', 2, ['x'], 'one-off')];

  assert.deepEqual(
    [statuses(replay(events, now), ['x']), statuses(replay(events.toReversed(), now), ['x'])],
    [{ x: 'closed:kept' }, { x: 'closed:kept' }],
  );
});

test('a weed two writers added is opened by the earliest add by clock and first seen at the earliest time', () => {
  const garden = replay(
    [
      addEvent('b1', 2, 'x', { at: '2026-11-07T10:00:00.000Z', note: 'later clock' }),
      addEvent('a1', 1, 'x', { at: '2026-11-08T10:00:00.000Z', note: 'earlier clock' }),
    ],
    now,
  );

  assert.deepEqual(
    garden.open.map((weed) => [weed.note, weed.firstAt]),
    [['earlier clock', '2026-11-07T10:00:00.000Z']],
  );
});

test('a log with a seed event is seeded', () => {
  const garden = replay([{ op: 'seed', uuid: 's1', clock: 1, at, sha: 'a'.repeat(40) }], now);

  assert.equal(garden.seeded, true);
});

test('a log is seeded when a seed event is among its other events, and not seeded without one', () => {
  const seed = { op: 'seed', uuid: 's2', clock: 2, at, sha: 'a'.repeat(40) } as const;

  assert.deepEqual(
    [replay([addEvent('a1', 1, 'x')], now).seeded, replay([addEvent('a1', 1, 'x'), seed], now).seeded],
    [false, true],
  );
});

test('the highest clock in the log is the one the next event counts on from', () => {
  assert.equal(maxClockOf([addEvent('a1', 3, 'x'), addEvent('b1', 7, 'y'), closeEvent('a2', 2, ['z'], 'one-off')]), 7);
});

test('an empty log has clock 0, so the first event stamped on it gets clock 1', () => {
  assert.equal(maxClockOf([]), 0);
});

test('an active claim makes its writer the owner of the class', () => {
  const garden = replay([claimEvent('c1', 1, 'writer-a')], now);

  assert.equal(garden.claims.get('any-type')?.writer, 'writer-a');
});

test('a released claim gives the class back', () => {
  const garden = replay([claimEvent('c1', 1, 'writer-a'), releaseEvent('r1', 2, 'c1')], now);

  assert.equal(garden.claims.has('any-type'), false);
});

test('a claim whose until is not after the reader clock has expired and gives the class back', () => {
  const garden = replay([claimEvent('c1', 1, 'writer-a', now.toISOString())], now);

  assert.equal(garden.claims.has('any-type'), false);
});

test('a claim taken a moment after the reader clock read the time is live, as another process takes one', () => {
  const later = {
    ...claimEvent('c1', 1, 'writer-b'),
    at: '2026-11-11T12:00:00.001Z',
    until: '2026-11-11T18:00:00.001Z',
  };

  assert.equal(replay([later], now).claims.get('any-type'), later);
});

test('a claim taken by a writer whose clock runs an hour ahead of the reader is live', () => {
  const ahead = {
    ...claimEvent('c1', 1, 'writer-b'),
    at: '2026-11-11T13:00:00.000Z',
    until: '2026-11-11T19:00:00.000Z',
  };

  assert.equal(replay([ahead], now).claims.get('any-type'), ahead);
});

test('a claim whose until is more than seven hours past the reader clock is not live, whatever its at says', () => {
  const skewed = {
    ...claimEvent('c1', 1, 'writer-b'),
    at: '2026-11-11T13:00:00.001Z',
    until: '2026-11-11T19:00:00.001Z',
  };

  assert.equal(replay([skewed], now).claims.get('any-type'), undefined);
});

test('a claim with a millisecond left on the reader clock is still live', () => {
  const ending = { ...claimEvent('c1', 1, 'writer-b'), until: '2026-11-11T12:00:00.001Z' };

  assert.equal(replay([ending], now).claims.get('any-type'), ending);
});

test('a claim whose until is six hours past the reader clock is live, as a claim taken now is', () => {
  const fresh = { ...claimEvent('c1', 1, 'writer-b'), at: now.toISOString(), until: '2026-11-11T18:00:00.000Z' };

  assert.equal(replay([fresh], now).claims.get('any-type'), fresh);
});

test('of two active claims of a class, the earliest by clock, then uuid, owns it on every replica', () => {
  const events = [claimEvent('c3', 2, 'writer-c'), claimEvent('cb', 1, 'writer-b'), claimEvent('ca', 1, 'writer-a')];

  assert.deepEqual(
    [events, events.toReversed()].map((replica) => replay(replica, now).claims.get('any-type')?.writer),
    ['writer-a', 'writer-a'],
  );
});

test('a renewal by the holder keeps the owner and moves its until to the renewed claim', () => {
  const renewedUntil = '2026-11-11T17:00:00.000Z';
  const events = [claimEvent('c1', 1, 'writer-a'), claimEvent('c2', 2, 'writer-a', renewedUntil)];
  const afterFirstUntil = new Date('2026-11-11T16:30:00.000Z');

  assert.deepEqual(
    [now, afterFirstUntil].map((reader) => replay(events, reader).claims.get('any-type')?.until),
    [renewedUntil, renewedUntil],
  );
});

function openWeed(fields: Partial<OpenWeed>): OpenWeed {
  return {
    id: `${fields.where ?? 'src/a.ts:1'}@${fields.firstAt ?? at}`,
    firstAt: at,
    class: 'any-type',
    where: 'src/a.ts:1',
    source: 'census:any-type',
    note: '',
    layer: null,
    regrownAfter: null,
    name: null,
    ...fields,
  };
}

const tendedClose: TendedClose = {
  op: 'close',
  uuid: '0f3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6',
  clock: 1,
  at,
  ids: ['x'],
  class: 'any-type',
  by: 'tometo/any-type@1a2b3c4',
  kind: 'tended',
  check: 'eslint.config.mjs',
};

test('groups count open weeds and distinct files per class, most first', () => {
  const events = [
    addEvent('a1', 1, 'w', { class: 'hollow-assertion', where: 'src/a.spec.ts:3', layer: 2 }),
    addEvent('a2', 2, 'x', { class: 'hollow-assertion', where: 'src/a.spec.ts:9', layer: 2 }),
    addEvent('a3', 3, 'y', { class: 'hollow-assertion', where: 'src/b.spec.ts:1', layer: 2 }),
    addEvent('a4', 4, 'z', { class: 'double-cast', where: 'src/c.ts:4', layer: 1 }),
  ];

  const groups = groupWeeds(replay(events, now).open);

  assert.deepEqual(
    groups.map((group) => [group.class, group.open, group.places, group.layer]),
    [
      ['hollow-assertion', 3, 2, 2],
      ['double-cast', 1, 1, 1],
    ],
  );
});

test('a group counts a file once with or without a line, counts regrown weeds, and takes the lowest layer and first sighting', () => {
  const [group] = groupWeeds([
    openWeed({ where: 'src/a.ts:12', firstAt: '2026-11-07T10:00:00.000Z', layer: 3, regrownAfter: tendedClose }),
    openWeed({ where: 'src/a.ts:34', firstAt: '2026-11-06T09:00:00.000Z', layer: 1, regrownAfter: tendedClose }),
    openWeed({ where: 'src/a.ts', firstAt: '2026-11-08T00:00:00.000Z' }),
    openWeed({ where: 'src/x:1.ts:4' }),
    openWeed({ where: 'src/x:1.ts:9' }),
  ]);

  assert.deepEqual(group, {
    class: 'any-type',
    open: 5,
    places: 2,
    regrown: 2,
    firstAt: '2026-11-06T09:00:00.000Z',
    layer: 1,
  });
});

test('a class whose weeds name no layer has no layer', () => {
  assert.equal(groupWeeds([openWeed({})])[0]?.layer, null);
});

test('groups sort by open weeds, then by regrowth, then by name', () => {
  const groups = groupWeeds([
    openWeed({ class: 'b-one', where: 'b' }),
    openWeed({ class: 'a-one', where: 'a' }),
    openWeed({ class: 'c-regrown', where: 'c', regrownAfter: tendedClose }),
    openWeed({ class: 'd-three', where: 'd1' }),
    openWeed({ class: 'd-three', where: 'd2' }),
    openWeed({ class: 'd-three', where: 'd3' }),
  ]);

  assert.deepEqual(
    groups.map((group) => group.class),
    ['d-three', 'c-regrown', 'a-one', 'b-one'],
  );
});

test("groups alike in open weeds and regrowth sort by name in code-unit order, whatever the machine's language", () => {
  const groups = groupWeeds([openWeed({ class: 'ab-cast', where: 'a' }), openWeed({ class: 'aa-cast', where: 'b' })]);

  assert.deepEqual(
    groups.map((group) => group.class),
    ['aa-cast', 'ab-cast'],
  );
});

test('stamping gives the drafts the next clocks after the replica, in order, and the writer time', () => {
  const drafts = [
    { op: 'seed', sha: 'a'.repeat(40) },
    { op: 'release', class: 'any-type', claim: 'c1' },
  ] as const;

  assert.deepEqual(
    stamp(drafts, 7, now).map((event) => [event.op, event.clock, event.at]),
    [
      ['seed', 8, now.toISOString()],
      ['release', 9, now.toISOString()],
    ],
  );
});
