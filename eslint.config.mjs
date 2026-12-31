import tseslint from 'typescript-eslint';

// Correctness rules only. TypeScript owns type diagnostics; the model reviews design.
export default [
  { ignores: ['node_modules/**', 'dist/**', 'coverage/**'] },
  {
    files: ['src/**/*.ts', 'api/**/*.ts', 'ops/vantage/**/*.ts', 'ops/capacity/granot-*.ts', 'ops/local-runtime.ts', 'ops/local-runtime.test.ts', 'ops/dev-server.ts', 'ops/route-inventory.ts', 'ops/sheet-sync-recovery/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      'constructor-super': 'error',
      'no-async-promise-executor': 'error',
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-debugger': 'error',
      'no-duplicate-case': 'error',
      'no-unreachable': 'error',
      'no-unsafe-finally': 'error',
      'use-isnan': 'error',
      'valid-typeof': 'error',
      '@typescript-eslint/await-thenable': 'off'
    }
  },
  {
    files: ['src/**/*.ts', 'api/**/*.ts'],
    ignores: ['**/*.test.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', { paths: [{
        name: 'googleapis',
        allowTypeImports: true,
        message: 'Import google from src/services/googleAuth/googleClient; the package root loads every Google API into every function build.'
      }] }]
    }
  },
  {
    files: ['ops/quality/**/*.mjs'],
    rules: { 'no-async-promise-executor': 'error', 'no-debugger': 'error', 'no-duplicate-case': 'error', 'no-unreachable': 'error', 'no-unsafe-finally': 'error', 'use-isnan': 'error' }
  }
];
