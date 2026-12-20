import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byCodeUnit, escapeUnprintable, holdsWhole, isRecord, placeOf, wholeNumber } from './log-fields.ts';

test('a record is a non-null object that is not an array', () => {
  assert.deepEqual([{}, { a: 1 }, null, [], 'x', 1].map(isRecord), [true, true, false, false, false, false]);
});

test('a whole number is plain digits only, not hex, an exponent or padding', () => {
  assert.deepEqual(['12', '0x10', '1e1', ' 1', '1 ', ''].map(wholeNumber), [12, NaN, NaN, NaN, NaN, NaN]);
});

test('an unprintable character is written as its code point in hex', () => {
  assert.equal(escapeUnprintable('a\u001bb'), 'a\\u{1b}b');
});

test("a weed's path drops only a line number at its end", () => {
  assert.deepEqual(['src/a.ts:12', 'src/a.ts', 'src/b:2.ts:7', 'src/c.ts:x'].map(placeOf), [
    'src/a.ts',
    'src/a.ts',
    'src/b:2.ts',
    'src/c.ts:x',
  ]);
});

test('a part is held whole at either end of the text, or later in it after a match inside a longer word', () => {
  const pathCharacter = /[\w./-]/;

  assert.deepEqual(
    [
      holdsWhole('a.ts', 'a.ts', pathCharacter),
      holdsWhole("['a.ts']", 'a.ts', pathCharacter),
      holdsWhole('ba.ts a.ts', 'a.ts', pathCharacter),
    ],
    [true, true, true],
  );
});

test('a part with a part character right before or right after it is not held whole', () => {
  const pathCharacter = /[\w./-]/;

  assert.deepEqual(
    [
      holdsWhole('lib/a.ts', 'a.ts', pathCharacter),
      holdsWhole('a.tsx', 'a.ts', pathCharacter),
      holdsWhole('b.ts', 'a.ts', pathCharacter),
      holdsWhole('see /a.ts', 'a.ts', pathCharacter),
    ],
    [false, false, false, false],
  );
});

test('text compared by code unit gives -1 before, 1 after and 0 for the same text, an upper case letter before any lower case one', () => {
  assert.deepEqual([byCodeUnit('Z', 'a'), byCodeUnit('a', 'Z'), byCodeUnit('a', 'a')], [-1, 1, 0]);
});

test('a part held whole is found one character after a match of it that is not', () => {
  assert.equal(holdsWhole('a~~', '~', /a/), true);
});
