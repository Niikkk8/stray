import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/build-test/**',
      '**/build-live/**',
      '**/release/**',
      '**/captures/**',
      '**/assets/**',
      '**/data/**',
      'packages/art/preview/**'
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      // A leading underscore marks a parameter that an interface requires but an implementation ignores.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }]
    }
  },
  {
    // electron-builder loads these hooks with require().
    files: ['**/*.cjs'],
    rules: { '@typescript-eslint/no-require-imports': 'off' }
  },
  {
    // Renderer code runs in a browser page.
    files: ['packages/app/src/renderer/**/*.ts', 'packages/app/src/preload*.ts'],
    languageOptions: { globals: { ...globals.browser } }
  }
)
