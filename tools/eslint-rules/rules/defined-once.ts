import { sep } from 'node:path';
import { AST_NODE_TYPES, ESLintUtils, type TSESTree } from '@typescript-eslint/utils';

export const ruleName = 'defined-once';

interface Definition {
  readonly name: string;
  // The file, from the repository root, that holds the one definition; none where the name says too little to have one.
  readonly owner?: string;
  readonly message: string;
}

// A copy outside the owner that the rule allows, by file and name.
interface Copy {
  readonly file: string;
  readonly name: string;
}

type Options = [{ readonly definitions: readonly Definition[]; readonly copies: readonly Copy[] }];

// A module's own functions, which other modules import or copy; a closure inside a function is neither.
function atModuleLevel(node: TSESTree.Node): boolean {
  const { parent } = node;

  return (
    parent?.type === AST_NODE_TYPES.Program ||
    (parent?.type === AST_NODE_TYPES.ExportNamedDeclaration && parent.parent.type === AST_NODE_TYPES.Program)
  );
}

const nameAndFile = { name: { type: 'string' }, file: { type: 'string' } } as const;

export const rule = ESLintUtils.RuleCreator(() => import.meta.filename)<Options, 'redefined'>({
  name: ruleName,
  meta: {
    type: 'problem',
    docs: {
      description: 'A module-level function name is defined once, in its owner, so other modules import it.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          definitions: {
            type: 'array',
            items: {
              type: 'object',
              properties: { name: { type: 'string' }, owner: { type: 'string' }, message: { type: 'string' } },
              required: ['name', 'message'],
              additionalProperties: false,
            },
          },
          copies: {
            type: 'array',
            items: { type: 'object', properties: nameAndFile, required: ['name', 'file'], additionalProperties: false },
          },
        },
        required: ['definitions', 'copies'],
        additionalProperties: false,
      },
    ],
    messages: { redefined: '{{message}}' },
    defaultOptions: [{ definitions: [], copies: [] }],
  },
  create(context, [{ definitions, copies }]) {
    // ESLint may start in the repository or in a project's folder, so a path matches the end of the file's.
    const file = `/${context.filename.split(sep).join('/')}`;
    const isFile = (path: string | undefined): boolean => path !== undefined && file.endsWith(`/${path}`);

    function check(id: TSESTree.Identifier): void {
      const definition = definitions.find(({ name }) => name === id.name);

      if (
        definition === undefined ||
        isFile(definition.owner) ||
        copies.some((copy) => isFile(copy.file) && copy.name === id.name)
      ) {
        return;
      }

      context.report({ node: id, messageId: 'redefined', data: { message: definition.message } });
    }

    return {
      FunctionDeclaration(node) {
        if (node.id !== null && atModuleLevel(node)) {
          check(node.id);
        }
      },
      VariableDeclarator(node) {
        if (
          node.id.type === AST_NODE_TYPES.Identifier &&
          (node.init?.type === AST_NODE_TYPES.FunctionExpression ||
            node.init?.type === AST_NODE_TYPES.ArrowFunctionExpression) &&
          atModuleLevel(node.parent)
        ) {
          check(node.id);
        }
      },
    };
  },
});
