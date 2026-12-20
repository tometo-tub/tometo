// Run: node --test log-parse.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bedCommit, eventPath, eventPathPattern, parseEvent, replay, weedId } from './log.ts';
import type { GardenEvent } from './log.ts';
import { addEvent, at, claimEvent, closeEvent, later, releaseEvent, storedAdd, tend } from './test-events.ts';

test('an event lives in a shard named by the first two characters of its uuid', () => {
  assert.equal(
    eventPath('0f3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6'),
    'events/0f/0f3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6.json',
  );
});

const uuid = '0f3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6';
const weed = weedId('any-type', 'src/x.ts:1', 'census:any-type');

test('an event file that is not JSON parses to the reason it was skipped', () => {
  assert.equal(parseEvent(eventPath(uuid), '{"op":'), 'not JSON');
});

test('an add event file parses back to the event that was written', () => {
  const event = storedAdd(uuid, 3, { layer: 2, note: 'cast', sawCloses: ['c1'], sawTend: 't1' });

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('an add event file with the name its line defines parses back with that name', () => {
  const event = storedAdd(uuid, 3, { class: 'duplicate-function', name: 'later' });

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('an open weed carries the name its add recorded', () => {
  const garden = replay([storedAdd(uuid, 3, { class: 'duplicate-function', name: 'later' })], new Date(at));

  assert.equal(garden.open[0]?.name, 'later');
});

test('an add event file whose name holds a line break is skipped, as a refusal prints the name', () => {
  const event = storedAdd(uuid, 3, { class: 'duplicate-function', name: 'later\nclosed 1' });

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'name holds a line break or control character');
});

test('an add event file whose id is not the weed id of its class, where and source is skipped, so it cannot stand in for another weed', () => {
  const event = { ...storedAdd(uuid, 3), id: weedId('any-type', 'src/y.ts:1', 'census:any-type') };

  assert.equal(
    parseEvent(eventPath(uuid), JSON.stringify(event)),
    'id is not the weed id of its class, where and source',
  );
});

test('an add event file whose layer is not a whole number from 1 to 6 is skipped, as add refuses it', () => {
  const parse = (layer: number): GardenEvent | string =>
    parseEvent(eventPath(uuid), JSON.stringify(storedAdd(uuid, 3, { layer })));

  assert.deepEqual(
    [parse(0), parse(7), parse(2.5)],
    [
      'layer is not a whole number from 1 to 6',
      'layer is not a whole number from 1 to 6',
      'layer is not a whole number from 1 to 6',
    ],
  );
});

test('an add event file whose where is blank is skipped, as add refuses it', () => {
  const parse = (where: string): GardenEvent | string =>
    parseEvent(eventPath(uuid), JSON.stringify(storedAdd(uuid, 3, { where })));

  assert.deepEqual([parse(''), parse(' ')], ['where is blank', 'where is blank']);
});

test('an add event file whose source does not name its kind is skipped, as add refuses it', () => {
  const event = storedAdd(uuid, 3, { source: 'abc1234' });

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'source is not <kind>:<ref>');
});

test('an add event file whose source starts with anything but its kind is skipped', () => {
  const event = storedAdd(uuid, 3, { source: 'Census:seed' });

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'source is not <kind>:<ref>');
});

test('an add event file at layer 1 or 6, the first and last layers, parses', () => {
  const parse = (layer: number): GardenEvent | string =>
    parseEvent(eventPath(uuid), JSON.stringify(storedAdd(uuid, 3, { layer })));

  assert.deepEqual([parse(1), parse(6)], [storedAdd(uuid, 3, { layer: 1 }), storedAdd(uuid, 3, { layer: 6 })]);
});

test('an event file whose uuid is not its file name is skipped, so it cannot shadow another event', () => {
  const other = 'ff3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6';

  assert.equal(parseEvent(eventPath(other), JSON.stringify(storedAdd(uuid, 3))), 'uuid is not its file name');
});

test('an event file whose uuid is not a lowercase UUID is skipped, though it is its file name', () => {
  const parse = (name: string): GardenEvent | string =>
    parseEvent(eventPath(name), JSON.stringify(addEvent(name, 3, 'x')));

  assert.deepEqual([parse('not-a-uuid'), parse(uuid.toUpperCase())], ['uuid is not a UUID', 'uuid is not a UUID']);
});

test('an event file whose uuid has text before or after a UUID is skipped, though it is its file name', () => {
  const parse = (name: string): GardenEvent | string =>
    parseEvent(eventPath(name), JSON.stringify(addEvent(name, 3, 'x')));

  assert.deepEqual([parse(`a${uuid}`), parse(`${uuid}a`)], ['uuid is not a UUID', 'uuid is not a UUID']);
});

test('an event file whose class has text after a kebab-case class id is skipped', () => {
  const event = storedAdd(uuid, 3, { class: 'any-type!' });

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'class "any-type!" is not a kebab-case class id');
});

test('the bed commit of a tend close is what its by names after the @', () => {
  assert.equal(bedCommit(tend(uuid, 4, [weed]).by), '1a2b3c4');
});

test('an event file whose at is not a date is skipped', () => {
  const event = { ...storedAdd(uuid, 3), at: 'yesterday' };

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'at is not a date');
});

test('an event file whose clock is past the whole numbers a double holds is skipped, so it cannot stop later clocks', () => {
  const parse = (clock: string): GardenEvent | string =>
    parseEvent(eventPath(uuid), JSON.stringify(storedAdd(uuid, 3)).replace('"clock":3', `"clock":${clock}`));

  assert.deepEqual(
    [parse('1e400'), parse('9007199254740992')],
    ['clock is not a whole number from 0', 'clock is not a whole number from 0'],
  );
});

test('an event file whose clock is below 0 is skipped', () => {
  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(storedAdd(uuid, -1))), 'clock is not a whole number from 0');
});

test('an event file at clock 0 parses, since the clock counts from 0', () => {
  const event = storedAdd(uuid, 0);

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('an event file whose at is a date in another form than the UTC one writers stamp is skipped', () => {
  const parse = (time: string): GardenEvent | string =>
    parseEvent(eventPath(uuid), JSON.stringify({ ...storedAdd(uuid, 3), at: time }));

  assert.deepEqual(
    [parse('Wed, 11 Nov 2026 10:00:00 GMT'), parse('2026-11-11 10:00')],
    ['at is not a date', 'at is not a date'],
  );
});

test('an event file whose at is past year 9999 is skipped, so string order stays time order', () => {
  const event = { ...storedAdd(uuid, 3), at: '+010000-01-01T00:00:00.000Z' };

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'at is not a date');
});

test('a claim event file whose until is not a date is skipped, rather than read as expired', () => {
  const event = { ...claimEvent(uuid, 5, 'writer-a'), until: 'tomorrow' };

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'until is not a date');
});

test('a claim event file whose until is a local time is skipped, so every reader ends the claim at the same moment', () => {
  const event = { ...claimEvent(uuid, 5, 'writer-a'), until: '2026-11-11 16:00' };

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'until is not a date');
});

test('a claim event file whose until is more than six hours after its at is skipped, so no claim holds a class for good', () => {
  const event = { ...claimEvent(uuid, 5, 'writer-a'), until: '2026-11-11T16:00:00.001Z' };

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), "until is more than a claim's lifetime after at");
});

test('a close event file parses back to the event that was written', () => {
  const event = closeEvent(uuid, 4, [weed, weedId('any-type', 'src/y.ts:1', 'census:any-type')], 'one-off');

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('a close event file that names no weed is skipped, as a close of nothing open writes nothing', () => {
  const event = closeEvent(uuid, 4, [], 'one-off');

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'close names no weed');
});

test('a close event file that names something other than a weed id is skipped', () => {
  const parse = (id: string): GardenEvent | string =>
    parseEvent(eventPath(uuid), JSON.stringify(closeEvent(uuid, 4, [weed, id], 'one-off')));

  assert.deepEqual(
    [parse('x'), parse(`0${weed}`), parse(`${weed}0`)],
    [
      'close names something other than a weed id',
      'close names something other than a weed id',
      'close names something other than a weed id',
    ],
  );
});

test('a one-off or kept close event file whose reason is blank is skipped, as close refuses it', () => {
  const parse = (by: string): GardenEvent | string =>
    parseEvent(eventPath(uuid), JSON.stringify({ ...closeEvent(uuid, 4, [weed], 'kept'), by }));

  assert.deepEqual([parse(''), parse(' ')], ['by is blank', 'by is blank']);
});

test('a tend close event file whose check is blank is skipped, as close-class refuses it', () => {
  const parse = (check: string): GardenEvent | string =>
    parseEvent(eventPath(uuid), JSON.stringify({ ...tend(uuid, 4, [weed]), check }));

  assert.deepEqual([parse(''), parse(' ')], ['check is blank', 'check is blank']);
});

test('a tend close event file parses back with its bed and check', () => {
  const event = tend(uuid, 4, [weed]);

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('a tend close event file naming a bed commit by its full SHA-256 id parses back', () => {
  const event = { ...tend(uuid, 4, [weed]), by: `tometo/any-type@${'a'.repeat(64)}` };

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('a tend close event file naming a bed commit longer than any object id is skipped', () => {
  const event = { ...tend(uuid, 4, [weed]), by: `tometo/any-type@${'a'.repeat(65)}` };

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'tend close names no tometo/<class>@<commit>');
});

test('a tend close event file that names no bed of its own class is skipped', () => {
  const event = { ...tend(uuid, 4, [weed]), by: 'tometo/other@1a2b3c4' };

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'tend close names no tometo/<class>@<commit>');
});

test('a tend close event file naming its bed in the old bed/<class>@<commit> form is skipped', () => {
  const event = { ...tend(uuid, 4, [weed]), by: 'bed/any-type@1a2b3c4' };

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'tend close names no tometo/<class>@<commit>');
});

test('a tend close event file whose by holds a bed inside other text is skipped', () => {
  const parse = (by: string): GardenEvent | string =>
    parseEvent(eventPath(uuid), JSON.stringify({ ...tend(uuid, 4, [weed]), by }));

  assert.deepEqual(
    [parse('xtometo/any-type@1a2b3c4'), parse('tometo/any-type@1a2b3c4x')],
    ['tend close names no tometo/<class>@<commit>', 'tend close names no tometo/<class>@<commit>'],
  );
});

test('a kept close event file parses back to the event that was written', () => {
  const event = closeEvent(uuid, 4, [weed], 'kept');

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('an add event file with no layer and no tend seen parses back to the event that was written', () => {
  const event = storedAdd(uuid, 3, { layer: null, sawTend: null });

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('a claim event file parses back to the event that was written', () => {
  const event = claimEvent(uuid, 5, 'writer-a');

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('a release event file parses back to the event that was written', () => {
  const event = releaseEvent(uuid, 6, 'ff3c2a6e-1b2d-4c5e-8f90-a1b2c3d4e5f6');

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('a release event file whose claim is not an event uuid is skipped', () => {
  const event = releaseEvent(uuid, 6, 'c1');

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'claim is not a UUID');
});

test("an event's path is its uuid's file in the folder of the uuid's first two digits, and nothing around it", () => {
  const path = eventPath(uuid);

  assert.deepEqual(
    [path, `x/${path}`, `${path}.bak`].map((candidate) => eventPathPattern.test(candidate)),
    [true, false, false],
  );
});

test('a seed event file whose sha is not a full commit id is skipped', () => {
  const event = { op: 'seed', uuid, clock: 7, at, sha: '--x' } as const;

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'sha is not a full commit id');
});

test('a seed event file whose sha holds a commit id among other characters, or a short one, is skipped', () => {
  const parse = (sha: string): GardenEvent | string =>
    parseEvent(eventPath(uuid), JSON.stringify({ op: 'seed', uuid, clock: 7, at, sha }));

  assert.deepEqual([`${'a'.repeat(40)}b`, `g${'a'.repeat(40)}`, 'a'].map(parse), [
    'sha is not a full commit id',
    'sha is not a full commit id',
    'sha is not a full commit id',
  ]);
});

test("a seed event file naming a SHA-256 repository's 64-digit commit id parses", () => {
  const event = { op: 'seed', uuid, clock: 7, at, sha: 'b'.repeat(64) } as const;

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('a seed event file parses back to the event that was written', () => {
  const event = { op: 'seed', uuid, clock: 7, at, sha: 'a'.repeat(40) } as const;

  assert.deepEqual(parseEvent(eventPath(uuid), JSON.stringify(event)), event);
});

test('an event file with an op this version does not know is skipped and names the op', () => {
  const text = JSON.stringify({ op: 'prune', uuid, clock: 8, at });

  assert.equal(parseEvent(eventPath(uuid), text), 'unknown op "prune"');
});

test('an event file whose class is not a kebab-case class id is skipped, since bed refs are built from it', () => {
  const event = claimEvent(uuid, 5, 'writer-a', later, '../main');

  assert.equal(parseEvent(eventPath(uuid), JSON.stringify(event)), 'class "../main" is not a kebab-case class id');
});

test('an event file whose text holds a line break or control character is skipped, since commands print it raw', () => {
  const parse = (event: object): GardenEvent | string => parseEvent(eventPath(uuid), JSON.stringify(event));

  assert.deepEqual(
    [
      parse(addEvent(uuid, 3, 'x\nforged')),
      parse(storedAdd(uuid, 3, { where: 'src/a.ts:1\nforged' })),
      parse(storedAdd(uuid, 3, { source: 'census:\u001b[31m' })),
      parse(storedAdd(uuid, 3, { note: 'a\u202eb' })),
      parse({ ...tend(uuid, 4, [weed]), check: 'checks/a\u0000.mjs' }),
      parse({ ...closeEvent(uuid, 4, [weed], 'one-off'), by: 'reason\rmore' }),
      parse({ ...claimEvent(uuid, 5, 'writer-a'), holder: 'a\u2028b' }),
    ],
    [
      'id holds a line break or control character',
      'where holds a line break or control character',
      'source holds a line break or control character',
      'note holds a line break or control character',
      'check holds a line break or control character',
      'by holds a line break or control character',
      'holder holds a line break or control character',
    ],
  );
});

test('each malformed event file says what is wrong with it', () => {
  const base = { uuid, clock: 1, at };
  const parse = (fields: object): GardenEvent | string => parseEvent(eventPath(uuid), JSON.stringify(fields));

  assert.deepEqual(
    [
      parse([]),
      parse({ op: 'seed', uuid, at }),
      parse({ ...storedAdd(uuid, 1), sawCloses: [1] }),
      parse({ ...storedAdd(uuid, 1), sawCloses: ['c1', 1] }),
      parse({ ...closeEvent(uuid, 1, [weed], 'one-off'), ids: 'x' }),
      parse({ ...closeEvent(uuid, 1, [weed], 'one-off'), check: 'eslint.config.mjs' }),
      parse({ ...claimEvent(uuid, 1, 'writer-a'), until: 1 }),
      parse({ ...base, op: 'release', class: 'any-type' }),
      parse({ ...base, op: 'seed' }),
    ],
    [
      'not an object',
      'missing uuid, clock or at',
      'malformed add',
      'malformed add',
      'malformed close',
      'malformed close',
      'malformed claim',
      'malformed release',
      'malformed seed',
    ],
  );
});
