// Run: node --test log-plans.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  claimRefusal,
  keptAdds,
  latestTendedClose,
  losingClaims,
  planAdd,
  planClaim,
  planClose,
  planDecline,
  planGiveBack,
  planRelease,
  releasedClaims,
  releasesOfClaim,
  releasesOfLostClaims,
  replay,
  weedId,
} from './log.ts';
import type { AddInput, GardenEvent } from './log.ts';
import { addEvent, at, claimEvent, closeEvent, eventsNow as now, later, releaseEvent, tend } from './test-events.ts';

function input(overrides: Partial<AddInput> = {}): AddInput {
  return { class: 'any-type', where: 'src/a.ts:1', source: 'census:any-type', note: 'cast', layer: 2, ...overrides };
}

test('an add of a weed the log has never seen is added, and records that its writer saw no close', () => {
  const id = weedId('any-type', 'src/a.ts:1', 'census:any-type');

  assert.deepEqual(planAdd([], input(), now), {
    said: 'added',
    id,
    drafts: [{ op: 'add', id, ...input(), sawCloses: [], sawTend: null }],
  });
});

test('a decline of a weed the log has never seen adds it and keeps it with the reason in one plan', () => {
  const id = weedId('any-type', 'src/a.ts:1', 'census:any-type');

  assert.deepEqual(planDecline([], input(), now), {
    id,
    drafts: [
      { op: 'add', id, ...input(), sawCloses: [], sawTend: null },
      { op: 'close', ids: [id], class: 'any-type', kind: 'kept', by: 'cast', check: null },
    ],
  });
});

test('a decline of an open weed keeps it without a second add, and of a kept weed writes nothing', () => {
  const id = weedId('any-type', 'src/a.ts:1', 'census:any-type');
  const kept = [addEvent('a1', 1, id), closeEvent('a2', 2, [id], 'kept')];

  assert.deepEqual(
    [planDecline([addEvent('a1', 1, id)], input(), now).drafts, planDecline(kept, input(), now)],
    [[{ op: 'close', ids: [id], class: 'any-type', kind: 'kept', by: 'cast', check: null }], { id, drafts: [] }],
  );
});

test('an add of a weed the log shows open is seen and writes nothing', () => {
  const id = weedId('any-type', 'src/a.ts:1', 'census:any-type');

  assert.deepEqual(planAdd([addEvent('a1', 1, id)], input(), now), { said: 'seen', id, drafts: [] });
});

test('an add of a weed any kept close names is kept and writes nothing, even after a later close of another kind', () => {
  const id = weedId('any-type', 'src/a.ts:1', 'census:any-type');
  const events = [addEvent('a1', 1, id), closeEvent('a2', 2, [id], 'kept'), closeEvent('b2', 3, [id], 'one-off')];

  assert.deepEqual(planAdd(events, input(), now), { said: 'kept', id, drafts: [] });
});

test('an add of a weed closed before records every close of it its writer saw', () => {
  const id = weedId('any-type', 'src/a.ts:1', 'census:any-type');
  const events = [
    addEvent('a1', 1, id),
    closeEvent('a2', 2, [id], 'one-off'),
    closeEvent('b2', 2, [id, 'other'], 'one-off'),
  ];

  const outcome = planAdd(events, input(), now);

  assert.deepEqual(outcome.said === 'added' ? outcome.drafts[0].sawCloses : null, ['a2', 'b2']);
});

test('an add records only the closes that name its weed, so a keep of another weed neither keeps it nor is seen', () => {
  const id = weedId('any-type', 'src/a.ts:1', 'census:any-type');
  const events = [addEvent('a1', 1, 'other'), closeEvent('a2', 2, ['other'], 'kept')];

  assert.deepEqual(planAdd(events, input(), now), {
    said: 'added',
    id,
    drafts: [{ op: 'add', id, ...input(), sawCloses: [], sawTend: null }],
  });
});

test('an add is neither kept nor records the close by a keep of another class that names its weed', () => {
  const id = weedId('any-type', 'src/a.ts:1', 'census:any-type');

  assert.deepEqual(planAdd([closeEvent('k1', 1, [id], 'kept', 'other')], input(), now), {
    said: 'added',
    id,
    drafts: [{ op: 'add', id, ...input(), sawCloses: [], sawTend: null }],
  });
});

test('the kept adds of a class are its adds that a kept close of that class names', () => {
  const kept = addEvent('a1', 1, 'x', { class: 'duplicate-function' });
  const events = [
    kept,
    addEvent('a2', 2, 'y', { class: 'duplicate-function' }),
    addEvent('a3', 3, 'x'),
    closeEvent('a4', 4, ['x'], 'kept', 'duplicate-function'),
    closeEvent('a5', 5, ['y'], 'one-off', 'duplicate-function'),
    closeEvent('a6', 6, ['y'], 'kept'),
  ];

  assert.deepEqual(keptAdds(events, 'duplicate-function'), [kept]);
});

test('an add of a class a tend pass closed is regrown and records the latest tend close of its class it saw', () => {
  const events = [
    tend('t5', 5, ['o1'], 'other'),
    tend('t4', 4, ['w2']),
    tend('t2', 2, ['w1']),
    addEvent('a1', 1, 'w1'),
    addEvent('a3', 3, 'w2'),
  ];

  const outcome = planAdd(events, input(), now);

  assert.deepEqual(
    [outcome.said, outcome.said === 'regrown' ? [outcome.drafts[0].sawTend, outcome.after.uuid] : null],
    ['regrown', ['t4', 't4']],
  );
});

test("a class's latest tended close passes over a later one-off close of it and a later tend of another class", () => {
  const tended = tend('t1', 1, ['x']);

  assert.equal(
    latestTendedClose([tended, closeEvent('o1', 2, ['y'], 'one-off'), tend('t2', 3, ['z'], 'other')], 'any-type'),
    tended,
  );
});

const oneOff = { kind: 'one-off', by: 'generated code', check: null } as const;

test('a close that finds nothing open says so and writes nothing', () => {
  assert.deepEqual(planClose([], { target: { id: 'x' }, ...oneOff }, 'writer-a', now), {
    said: 'nothing open',
    drafts: [],
  });
});

test('a close by id writes one close event naming that open weed and its class', () => {
  const events = [addEvent('a1', 1, 'x'), addEvent('a2', 2, 'y')];

  assert.deepEqual(planClose(events, { target: { id: 'x' }, ...oneOff }, 'writer-a', now), {
    said: 'closed',
    closed: ['x'],
    drafts: [{ op: 'close', ids: ['x'], class: 'any-type', ...oneOff }],
  });
});

test('a close of a class writes one close event naming every open weed of that class', () => {
  const events = [addEvent('a1', 1, 'x'), addEvent('a2', 2, 'y', { class: 'other' }), addEvent('a3', 3, 'z')];

  assert.deepEqual(planClose(events, { target: { class: 'any-type' }, ...oneOff }, 'writer-a', now), {
    said: 'closed',
    closed: ['x', 'z'],
    drafts: [{ op: 'close', ids: ['x', 'z'], class: 'any-type', ...oneOff }],
  });
});

const tendedBy = { kind: 'tended', by: 'tometo/any-type@abc1234', check: ['a.mjs', 'b.mjs'] } as const;

test("a tended close of a class leaves its baselined weeds open and joins the check files in the event's check", () => {
  const events = [addEvent('a1', 1, 'x'), addEvent('a2', 2, 'y'), addEvent('a3', 3, 'z')];

  assert.deepEqual(planClose(events, { target: { class: 'any-type', baselined: ['y'] }, ...tendedBy }, 'w', now), {
    said: 'closed',
    closed: ['x', 'z'],
    drafts: [{ op: 'close', ids: ['x', 'z'], class: 'any-type', ...tendedBy, check: 'a.mjs, b.mjs' }],
  });
});

test('a keep says kept', () => {
  const keep = { kind: 'kept', by: 'on purpose', check: null } as const;

  const outcome = planClose([addEvent('a1', 1, 'x')], { target: { id: 'x' }, ...keep }, 'writer-a', now);

  assert.equal(outcome.said, 'kept');
});

test('a close is refused while another writer holds an active claim of the class', () => {
  const held = claimEvent('c1', 2, 'writer-b');

  assert.deepEqual(planClose([addEvent('a1', 1, 'x'), held], { target: { id: 'x' }, ...oneOff }, 'writer-a', now), {
    said: 'claimed by another',
    claim: held,
    drafts: [],
  });
});

test('a close by the holder also releases every active claim it holds of the class, renewals included', () => {
  const events = [
    addEvent('a1', 1, 'x'),
    claimEvent('c0', 2, 'writer-a', at),
    claimEvent('c1', 3, 'writer-a'),
    claimEvent('c2', 4, 'writer-a'),
    claimEvent('o1', 5, 'writer-a', later, 'other'),
  ];

  const outcome = planClose(events, { target: { class: 'any-type' }, ...oneOff }, 'writer-a', now);

  assert.deepEqual(outcome.said === 'closed' ? outcome.drafts.slice(1) : null, [
    { op: 'release', class: 'any-type', claim: 'c1' },
    { op: 'release', class: 'any-type', claim: 'c2' },
  ]);
});

test('a close by the holder releases only its own claims, not a later claim of the class by another writer', () => {
  const events = [addEvent('a1', 1, 'x'), claimEvent('c1', 2, 'writer-a'), claimEvent('c2', 3, 'writer-b')];

  const outcome = planClose(events, { target: { class: 'any-type' }, ...oneOff }, 'writer-a', now);

  assert.deepEqual(outcome.said === 'closed' ? outcome.drafts.slice(1) : null, [
    { op: 'release', class: 'any-type', claim: 'c1' },
  ]);
});

test('a close by id by the holder writes the close and no release, so the class stays claimed', () => {
  const events = [addEvent('a1', 1, 'x'), addEvent('a2', 2, 'y'), claimEvent('c1', 3, 'writer-a')];

  const outcome = planClose(events, { target: { id: 'x' }, ...oneOff }, 'writer-a', now);

  assert.deepEqual(outcome.said === 'closed' ? outcome.drafts : null, [
    { op: 'close', ids: ['x'], class: 'any-type', ...oneOff },
  ]);
});

test('an unpushed claim of a class another writer holds in the shared events loses, even with a lower clock', () => {
  const owner = claimEvent('cb', 5, 'writer-b');
  const mine = claimEvent('ca', 1, 'writer-a');

  assert.deepEqual(losingClaims([owner], [mine], 'writer-a', now), [{ claim: mine, owner }]);
});

test('an unpushed renewal of a class this writer owns through a shared claim does not lose', () => {
  assert.deepEqual(
    losingClaims([claimEvent('c1', 1, 'writer-a')], [claimEvent('c2', 2, 'writer-a')], 'writer-a', now),
    [],
  );
});

test('an unpushed claim of a class no other writer holds does not lose', () => {
  const shared = [claimEvent('o1', 1, 'writer-b', later, 'other')];

  assert.deepEqual(losingClaims(shared, [claimEvent('c2', 2, 'writer-a')], 'writer-a', now), []);
});

test("an unpushed claim beside another writer's expired claim does not lose", () => {
  const expired = claimEvent('cb', 1, 'writer-b', at);

  assert.deepEqual(losingClaims([expired], [claimEvent('c2', 2, 'writer-a')], 'writer-a', now), []);
});

test("an unpushed claim beside another writer's released claim does not lose", () => {
  const shared = [claimEvent('cb', 1, 'writer-b'), releaseEvent('rb', 2, 'cb')];

  assert.deepEqual(losingClaims(shared, [claimEvent('c2', 3, 'writer-a')], 'writer-a', now), []);
});

test('a release by the holder writes one release per live claim it holds of the class, renewals included', () => {
  const events = [
    claimEvent('c0', 1, 'writer-a', at),
    claimEvent('c1', 2, 'writer-a'),
    claimEvent('c2', 3, 'writer-a'),
    claimEvent('o1', 4, 'writer-a', later, 'other'),
  ];

  assert.deepEqual(planRelease(events, 'any-type', 'writer-a', now), {
    said: 'released',
    drafts: [
      { op: 'release', class: 'any-type', claim: 'c1' },
      { op: 'release', class: 'any-type', claim: 'c2' },
    ],
  });
});

test('the releases of a planned claim name each claim of its writer, class and until that no release names yet', () => {
  const events = [
    claimEvent('c1', 1, 'writer-a'),
    claimEvent('c2', 2, 'writer-a'),
    releaseEvent('r2', 3, 'c2'),
    claimEvent('c3', 4, 'writer-a', at),
    claimEvent('c4', 5, 'writer-b'),
    claimEvent('c5', 6, 'writer-a', later, 'other'),
  ];
  const planned = { op: 'claim', class: 'any-type', writer: 'writer-a', holder: 'Ada', until: later } as const;

  assert.deepEqual(releasesOfClaim(events, planned), [{ op: 'release', class: 'any-type', claim: 'c1' }]);
});

test("a give-back with none of the writer's claims leaving gives nothing back and never reads origin's events", () => {
  const shared = (): readonly GardenEvent[] => {
    throw new Error("origin's events were read");
  };

  assert.deepEqual(planGiveBack([claimEvent('cb', 1, 'writer-b')], shared, 'writer-a', now), []);
});

test("a give-back returns the writer's leaving claim that loses to a claim origin holds", () => {
  const owner = claimEvent('cb', 5, 'writer-b');
  const mine = claimEvent('ca', 1, 'writer-a');

  assert.deepEqual(
    planGiveBack([mine], () => [owner], 'writer-a', now),
    [{ claim: mine, owner }],
  );
});

test('the released claims are the claims the releases name, and nothing more', () => {
  assert.deepEqual(releasedClaims([claimEvent('c1', 1, 'writer-a'), releaseEvent('r1', 2, 'c1')]), new Set(['c1']));
});

test('a lost claim the events already release is not released again, so a second give-back writes nothing', () => {
  const owner = claimEvent('cb', 1, 'writer-b');
  const lost = [{ claim: claimEvent('ca', 2, 'writer-a'), owner }];

  assert.deepEqual(
    [releasesOfLostClaims([owner], lost), releasesOfLostClaims([owner, releaseEvent('ra', 3, 'ca')], lost)],
    [[{ op: 'release', class: 'any-type', claim: 'ca' }], []],
  );
});

test('a release by a writer that holds no claim of the class writes nothing and says so', () => {
  assert.deepEqual(planRelease([claimEvent('cb', 1, 'writer-b')], 'any-type', 'writer-a', now), {
    said: 'no claim',
    drafts: [],
  });
});

test('a claim of a named class with nothing open says nothing open and writes nothing', () => {
  assert.deepEqual(planClaim([addEvent('a1', 1, 'x', { class: 'other' })], 'any-type', 'writer-a', 'Ada', now), {
    said: 'nothing open',
    class: 'any-type',
    drafts: [],
  });
});

test('a claim of a named class with one open weed is claimed', () => {
  assert.equal(planClaim([addEvent('a1', 1, 'x')], 'any-type', 'writer-a', 'Ada', now).said, 'claimed');
});

test('a claim of a class another writer holds is taken', () => {
  const held = claimEvent('c1', 1, 'writer-b');

  assert.deepEqual(planClaim([held], 'any-type', 'writer-a', 'Ada on laptop', now), {
    said: 'taken',
    claim: held,
    drafts: [],
  });
});

test('a claim of a free class is claimed for six hours from now', () => {
  const events = [addEvent('a1', 1, 'x'), addEvent('a2', 2, 'y'), claimEvent('c1', 3, 'writer-b', at)];

  assert.deepEqual(planClaim(events, 'any-type', 'writer-a', 'Ada on laptop', now), {
    said: 'claimed',
    class: 'any-type',
    drafts: [
      {
        op: 'claim',
        class: 'any-type',
        writer: 'writer-a',
        holder: 'Ada on laptop',
        until: '2026-11-11T18:00:00.000Z',
      },
    ],
  });
});

test('a claim by the writer that holds the class renews it with a fresh until', () => {
  const events = [addEvent('a1', 1, 'x'), addEvent('a2', 2, 'y'), claimEvent('c1', 3, 'writer-a')];

  const outcome = planClaim(events, 'any-type', 'writer-a', 'Ada on laptop', now);

  assert.deepEqual(
    [outcome.said, outcome.said === 'claimed' ? outcome.drafts[0].until : null],
    ['claimed', '2026-11-11T18:00:00.000Z'],
  );
});

test('a writer may act on a class under its own live claim, and is refused one it holds no claim of or another holds', () => {
  const owner = claimEvent('c1', 1, 'writer-b');
  const garden = replay([owner, claimEvent('c2', 2, 'writer-a', later, 'other')], now);

  assert.deepEqual(
    [
      claimRefusal(garden, 'other', 'writer-a'),
      claimRefusal(garden, 'unclaimed-class', 'writer-a'),
      claimRefusal(garden, 'any-type', 'writer-a'),
    ],
    [undefined, { kind: 'unclaimed' }, { kind: 'held', owner }],
  );
});

test('a claim of the next ready class finds nothing ready when no class has two open weeds', () => {
  assert.deepEqual(planClaim([addEvent('a1', 1, 'x')], null, 'writer-a', 'Ada on laptop', now), {
    said: 'nothing ready',
    drafts: [],
  });
});

test('a claim of the next ready class finds nothing ready when a class has two open weeds in one file', () => {
  const events = [
    addEvent('a1', 1, 'x', { where: 'src/panel.spec.ts:412' }),
    addEvent('a2', 2, 'y', { where: 'src/panel.spec.ts:476' }),
  ];

  assert.deepEqual(planClaim(events, null, 'writer-a', 'Ada on laptop', now), { said: 'nothing ready', drafts: [] });
});

test('a claim of the next ready class takes a class with two open weeds', () => {
  const outcome = planClaim([addEvent('a1', 1, 'x'), addEvent('a2', 2, 'y')], null, 'writer-a', 'Ada on laptop', now);

  assert.deepEqual([outcome.said, outcome.said === 'claimed' ? outcome.class : null], ['claimed', 'any-type']);
});

test('a claim of the next ready class skips a class another writer holds', () => {
  const events = [
    addEvent('a1', 1, 'x'),
    addEvent('a2', 2, 'y'),
    addEvent('a3', 3, 'p', { class: 'other' }),
    addEvent('a4', 4, 'q', { class: 'other' }),
    claimEvent('c1', 5, 'writer-b'),
  ];

  const outcome = planClaim(events, null, 'writer-a', 'Ada on laptop', now);

  assert.deepEqual([outcome.said, outcome.said === 'claimed' ? outcome.class : null], ['claimed', 'other']);
});

test('a claim of the next ready class never picks stale-verification or repeated-lesson', () => {
  const events = ['stale-verification', 'repeated-lesson'].flatMap((weedClass, index) => [
    addEvent(`a${String(index)}x`, 1, `${weedClass}-x`, { class: weedClass }),
    addEvent(`a${String(index)}y`, 2, `${weedClass}-y`, { class: weedClass }),
  ]);

  assert.deepEqual(planClaim(events, null, 'writer-a', 'Ada on laptop', now), { said: 'nothing ready', drafts: [] });
});

test('a claim of the next ready class takes the class with the most open weeds first, as groups lists them', () => {
  const events = [
    addEvent('a1', 1, 'x'),
    addEvent('a2', 2, 'y'),
    addEvent('a3', 3, 'p', { class: 'other' }),
    addEvent('a4', 4, 'q', { class: 'other' }),
    addEvent('a5', 5, 'r', { class: 'other' }),
  ];

  const outcome = planClaim(events, null, 'writer-a', 'Ada on laptop', now);

  assert.deepEqual([outcome.said, outcome.said === 'claimed' ? outcome.class : null], ['claimed', 'other']);
});

test('a claim of the next ready class breaks a tie in open weeds by the most regrown', () => {
  const events = [
    addEvent('a1', 1, 'x'),
    addEvent('a2', 2, 'y'),
    addEvent('a3', 3, 'w', { class: 'other' }),
    tend('t4', 4, ['w'], 'other'),
    addEvent('a5', 5, 'p', { class: 'other', sawTend: 't4' }),
    addEvent('a6', 6, 'q', { class: 'other' }),
  ];

  const outcome = planClaim(events, null, 'writer-a', 'Ada on laptop', now);

  assert.deepEqual([outcome.said, outcome.said === 'claimed' ? outcome.class : null], ['claimed', 'other']);
});

test('a claim of the next ready class breaks a tie in open and regrown weeds by class name', () => {
  const events = [
    addEvent('a1', 1, 'x', { class: 'z-class' }),
    addEvent('a2', 2, 'y', { class: 'z-class' }),
    addEvent('a3', 3, 'p', { class: 'a-class' }),
    addEvent('a4', 4, 'q', { class: 'a-class' }),
  ];

  const outcome = planClaim(events, null, 'writer-a', 'Ada on laptop', now);

  assert.deepEqual([outcome.said, outcome.said === 'claimed' ? outcome.class : null], ['claimed', 'a-class']);
});
