import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-plugin-prettier';
import prettierConfig from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      'dist',
      'out',
      '.tmp',
      '.tmp-test',
      '.tmp-dictionary-test',
      'playwright-report',
      'test-results',
    ],
  },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended, prettierConfig],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
      prettier,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      'prettier/prettier': 'warn',
    },
  },
  {
    // 투영값 누수 경계: 문서(Y.Doc) 쓰기·동기화 계층은 화면용 사전 투영을 가져다 쓰지 않는다.
    files: [
      'src/collaboration/**/*.{ts,tsx}',
      'src/stores/canvas/**/*.{ts,tsx}',
      'src/stores/erd/**/*.{ts,tsx}',
      'src/stores/useCanvasStore.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '@/lib/dictionary-projection',
                '**/lib/dictionary-projection',
                '**/lib/dictionary-projection.js',
              ],
              message:
                '화면용 사전 투영값은 문서 쓰기·동기화 계층에서 쓰지 않는다 (투영값 누수 방지).',
            },
          ],
        },
      ],
    },
  },
);
