// @ts-check
import js from '@eslint/js';
import boundaries from 'eslint-plugin-boundaries';
import reactHooks from 'eslint-plugin-react-hooks';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

const WEB_SRC = 'packages/web/src';

export default defineConfig(
  globalIgnores([
    '**/dist/**',
    '**/node_modules/**',
    '**/coverage/**',
    '**/playwright-report/**',
    '**/test-results/**',
    'eslint.config.js',
    '.dependency-cruiser.cjs',
  ]),

  // ---------------------------------------------------------------------------
  // All TypeScript, type-aware. Each package owns its tsconfig.json; the
  // project service picks the nearest one for every file.
  // ---------------------------------------------------------------------------
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        projectService: {
          // Root-level TS that belongs to no package.
          allowDefaultProject: ['vite.shared.ts'],
          defaultProject: 'tsconfig.base.json',
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/array-type': ['error', { default: 'array-simple' }],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/consistent-type-exports': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-import-type-side-effects': 'error',
      'no-restricted-syntax': [
        'error',
        {
          selector: 'TSEnumDeclaration',
          message: 'Use a string-literal union (and a zod enum at boundaries) instead of enum.',
        },
      ],
    },
  },

  // Tests get a little slack.
  {
    files: ['**/*.test.{ts,tsx}', 'packages/web/e2e/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/no-empty-function': 'off',
    },
  },

  // ---------------------------------------------------------------------------
  // packages/web: React hooks + layer boundaries.
  //   protocol <- state <- net | game | ui
  //   game never imports net/ui; net never imports game/ui;
  //   ui imports game only in ui/WorldCanvas.tsx.
  // ---------------------------------------------------------------------------
  {
    files: ['packages/web/**/*.{ts,tsx}'],
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    files: [`${WEB_SRC}/**/*.{ts,tsx}`],
    plugins: { boundaries },
    settings: {
      // Resolve `./x.js` -> `./x.ts(x)` and workspace `exports` like TypeScript does.
      'import/resolver': {
        typescript: {
          project: 'packages/web/tsconfig.json',
        },
      },
      'boundaries/root-path': import.meta.dirname,
      'boundaries/include': [`${WEB_SRC}/**/*`],
      // Entry files directly under src/ (main.tsx, App.tsx, vite-env.d.ts) wire
      // everything together and are exempt from layer checks.
      'boundaries/ignore': [`${WEB_SRC}/*.{ts,tsx}`],
      // One folder = one layer; a file belongs to exactly one.
      'boundaries/elements': [
        { type: 'ui', pattern: `${WEB_SRC}/ui`, partialMatch: false },
        { type: 'game', pattern: `${WEB_SRC}/game`, partialMatch: false },
        { type: 'net', pattern: `${WEB_SRC}/net`, partialMatch: false },
        { type: 'state', pattern: `${WEB_SRC}/state`, partialMatch: false },
        { type: 'assets', pattern: `${WEB_SRC}/assets`, partialMatch: false },
        { type: 'test-support', pattern: `${WEB_SRC}/test`, partialMatch: false },
      ],
    },
    rules: {
      'boundaries/no-unknown-files': 'error',
      'boundaries/no-unknown-dependencies': 'error',
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          message:
            'Layer violation: {{ from.element.type }} may not import {{ to.element.type }} (protocol <- state <- net | game | ui; see eslint.config.js).',
          policies: [
            { from: { element: { type: 'state' } }, allow: { to: { element: { type: 'state' } } } },
            {
              from: { element: { type: 'assets' } },
              allow: { to: { element: { type: 'assets' } } },
            },
            {
              from: { element: { type: 'net' } },
              allow: { to: { element: { types: ['net', 'state'] } } },
            },
            {
              from: { element: { type: 'game' } },
              allow: { to: { element: { types: ['game', 'state', 'assets'] } } },
            },
            {
              // ui -> game is further restricted to WorldCanvas.tsx below.
              from: { element: { type: 'ui' } },
              allow: { to: { element: { types: ['ui', 'state', 'net', 'game'] } } },
            },
            {
              from: { element: { type: 'test-support' } },
              allow: {
                to: {
                  element: { types: ['ui', 'state', 'net', 'game', 'assets', 'test-support'] },
                },
              },
            },
          ],
        },
      ],
    },
  },
  {
    // Only WorldCanvas.tsx may touch the game; the rest of the HUD talks to the store.
    files: [`${WEB_SRC}/ui/**/*.{ts,tsx}`],
    ignores: [`${WEB_SRC}/ui/WorldCanvas.tsx`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/game', '**/game/**'],
              message: 'ui imports game only in ui/WorldCanvas.tsx (mount via GameBridge).',
            },
          ],
        },
      ],
    },
  },
);
