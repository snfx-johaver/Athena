module.exports = [
  {
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },
  {
    ignores: ['node_modules/**', 'public/**'],
  },
  {
    files: ['**/*.js', '**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
    rules: {
      'no-dupe-args': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
    },
  },
  {
    files: ['**/*.mjs', 'wakeword/**/*.js'],
    languageOptions: { sourceType: 'module' },
    rules: {
      'no-dupe-args': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
    },
  },
];
