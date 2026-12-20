import { RuleTester } from '@typescript-eslint/rule-tester';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, describe, it, test } from 'node:test';
import { rule, ruleName } from './defined-once.ts';

RuleTester.afterAll = after;
RuleTester.describe = (text, callback) => {
  describe(text, callback);
};
RuleTester.it = (text, callback) => {
  it(text, callback);
};
RuleTester.itOnly = (text, callback) => {
  it(text, { only: true }, callback);
};

const options = [
  {
    definitions: [
      { name: 'git', owner: 'scripts/store-git.ts', message: 'git is defined once, in scripts/store-git.ts.' },
      { name: 'main', message: 'main says too little.' },
    ],
    copies: [{ file: 'tools/kept.ts', name: 'git' }],
  },
] as const;

function at(file: string): string {
  return join(process.cwd(), file);
}

new RuleTester().run(ruleName, rule, {
  valid: [
    { code: 'export function git() {}', filename: at('scripts/store-git.ts'), options },
    { code: 'function git() {}', filename: at('tools/kept.ts'), options },
    { code: 'function run() { function git() {} const main = () => 0; }', filename: at('a.ts'), options },
    { code: 'const git = 1; let main;', filename: at('a.ts'), options },
    { code: 'export function run() {}', filename: at('a.ts'), options },
    { code: 'function git() {}', filename: at('a.ts') },
  ],
  invalid: [
    {
      code: 'function git() {}',
      filename: at('scripts/test-repo.ts'),
      options,
      errors: [{ messageId: 'redefined', data: { message: 'git is defined once, in scripts/store-git.ts.' } }],
    },
    {
      code: 'function git() {}',
      filename: at('my-scripts/store-git.ts'),
      options,
      errors: [{ messageId: 'redefined' }],
    },
    {
      code: 'export const git = function () {};',
      filename: at('tools/other.ts'),
      options,
      errors: [{ messageId: 'redefined', line: 1, column: 14 }],
    },
    {
      code: 'export const main = () => 0;',
      filename: at('scripts/store-git.ts'),
      options,
      errors: [{ messageId: 'redefined', data: { message: 'main says too little.' } }],
    },
    {
      code: 'function main() {}',
      filename: at('tools/kept.ts'),
      options,
      errors: [{ messageId: 'redefined' }],
    },
  ],
});

test('the rule is a problem whose report is the message its definition gives', () => {
  assert.equal(rule.meta.type, 'problem');
  assert.match(rule.meta.docs?.description ?? '', /defined once, in its owner/);
  assert.equal(rule.meta.messages.redefined, '{{message}}');
});
