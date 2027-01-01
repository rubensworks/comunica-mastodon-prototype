const config = require('@rubensworks/eslint-config');

module.exports = config([
  {
    files: [ '**/*.ts' ],
    languageOptions: {
      parserOptions: {
        tsconfigRootDir: __dirname,
        project: [ './tsconfig.eslint.json' ],
      },
    },
  },
  {
    rules: {
      'no-implicit-coercion': 'off',
      'import/no-nodejs-modules': 'off',
      'ts/no-extraneous-class': 'off',
      // JSON-LD keys and HTTP header names can't match camelCase
      'ts/naming-convention': 'off',
    },
  },
  {
    files: [ 'test/**/*.ts' ],
    rules: {
      // Expected HTML and error messages are long
      'max-len': 'off',
    },
  },
  {
    files: [ 'bin/**/*.ts' ],
    rules: {
      'unicorn/filename-case': 'off',
    },
  },
  {
    ignores: [ 'test-nginx/**', 'example/**', 'dist/**' ],
  },
]);
