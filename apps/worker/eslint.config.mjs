// @ts-check
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      'prettier/prettier': ['error', { endOfLine: 'auto' }],
    },
  },
  {
    files: [
      'src/graph/graph.spec.ts',
      'src/graph/nodes/identifyIntentNode.spec.ts',
      'src/graph/nodes/specialistNodes.spec.ts',
    ],
    rules: {
      '@typescript-eslint/no-unnecessary-type-assertion': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
    },
  },
  {
    files: ['src/graph/graph.spec.ts'],
    rules: {
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    files: [
      'src/graph/nodes/identifyIntentNode.spec.ts',
      'src/graph/nodes/specialistNodes.spec.ts',
      'src/services/ai/open-router.service.spec.ts',
      'src/services/triage/triage-publication.service.spec.ts',
    ],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
    },
  },
  {
    files: [
      'src/services/aws/sqs-consumer.service.spec.ts',
      'src/services/github/github-issue-comments.client.spec.ts',
      'src/services/triage/triage-publication.service.spec.ts',
      'src/tools/project-catalog.tool.spec.ts',
    ],
    rules: {
      '@typescript-eslint/unbound-method': 'off',
    },
  },
);
