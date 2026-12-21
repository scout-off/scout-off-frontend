const js = require('@eslint/js');
const n = require('eslint-plugin-n');
const globals = require('globals');

module.exports = [
  js.configs.recommended,
  n.configs['flat/recommended-script'],
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      // The backend is CommonJS; `n`'s module config assumes ESM.
      'n/no-missing-require': 'error',
      'n/no-unpublished-require': 'off',
      'n/no-extraneous-require': 'error',
      'n/no-unsupported-features/es-syntax': 'off',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    ignores: ['node_modules/**', 'data/**', 'coverage/**'],
  },
];
