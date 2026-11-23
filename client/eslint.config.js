import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-plugin-prettier';
import prettierConfig from 'eslint-config-prettier';

/** 저장 모델 작성기 (사전 소유 필드 쓰기 판정의 유일한 지점) */
const WRITER_FILE = 'src/collaboration/plugins/erd/erd-dictionary-writer.ts';

/** 저장 모델 작성기 우회 금지: 쓰기 잠금 원시 판정 직접 사용, 흡수된 경로별 규칙 모듈 */
const WRITER_RESTRICTED_PATTERNS = [
  {
    group: ['**/dictionary-link-lock', '**/dictionary-link-lock.js'],
    importNames: ['getStoredColumnFieldLock', 'getStoredTableFieldLock'],
    message:
      '쓰기 잠금 판정은 저장 모델 작성기(erd-dictionary-writer)의 isCodeBlock*Locked를 쓴다.',
  },
  {
    group: ['**/dsl-dictionary-ownership', '**/dsl-dictionary-ownership.js'],
    message: '파싱 결과 쓰기 판정은 저장 모델 작성기(planParsedSchemaWrite)로 흡수됐다.',
  },
];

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
    // 저장 모델 작성기 경계: 사전에 영향을 주는 문서 명령의 승인 표식은 작성기만 붙인다.
    // 작성기 밖에서 승인 타입으로 캐스팅하면 작성기를 우회한 쓰기다.
    files: ['src/**/*.{ts,tsx}'],
    ignores: [WRITER_FILE],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            ":matches(TSAsExpression, TSTypeAssertion) TSTypeReference[typeName.name='DictionaryWriteApproved']",
          message:
            '작성기 승인 표식은 erd-dictionary-writer만 붙인다. 작성기 판정(write*/plan*)을 거쳐 승인값을 받는다.',
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: WRITER_RESTRICTED_PATTERNS,
        },
      ],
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
    ignores: [WRITER_FILE],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...WRITER_RESTRICTED_PATTERNS,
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
  {
    // 작성기 자신도 화면용 투영 모듈을 가져오지 않는다(투영 함수만 입력으로 받는다).
    files: [WRITER_FILE],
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
