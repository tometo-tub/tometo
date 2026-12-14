import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escapeUnprintable, holdsWhole } from './log-fields.ts';

test('an unprintable character is written as its code point in hex', () => {
  assert.equal(escapeUnprintable('a\u001bb'), 'a\\u{1b}b');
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
    ],
    [false, false, false],
  );
});
