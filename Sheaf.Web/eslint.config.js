import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import pluginQuery from '@tanstack/eslint-plugin-query'

export default tseslint.config(
  { ignores: ['dist', 'dev-dist', 'src/api/schema.d.ts'] },
  ...pluginQuery.configs['flat/recommended'],
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      // Path imports keep dev startup and rebuilds fast (mui.com/material-ui/guides/minimizing-bundle-size).
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@mui/[^/]+$',
              message: "Import from the component's path, e.g. '@mui/material/Button', not the package barrel.",
            },
          ],
        },
      ],
    },
  },
)
