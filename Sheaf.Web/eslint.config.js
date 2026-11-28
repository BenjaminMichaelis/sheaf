import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import pluginQuery from '@tanstack/eslint-plugin-query'

/** MUI guidance that a syntax selector can check (mui.com/material-ui/guides). */
const muiRestrictedSyntax = [
  {
    selector:
      "JSXAttribute[name.name='onClick'] > JSXExpressionContainer > ArrowFunctionExpression > CallExpression.body[callee.name='navigate'][arguments.length=1]:matches([arguments.0.type='Literal'], [arguments.0.type='TemplateLiteral'])",
    message: 'Pass the path as href so the control renders as a real link (mui.com/material-ui/integrations/routing).',
  },
  {
    selector: 'JSXAttribute[name.name=/^[A-Z][A-Za-z]*Props$/]',
    message: 'Use slotProps instead of the older *Props props (mui.com/material-ui/guides/composition).',
  },
  {
    selector: 'Literal[value=/^\\s*@media/], TemplateElement[value.raw=/^\\s*@media/]',
    message: 'Use responsive sx values or theme.breakpoints instead of raw media queries (mui.com/material-ui/guides/responsive-ui).',
  },
]

/** The MUI testing guide: query what the user sees, not MUI's markup, and don't snapshot. */
const muiTestRestrictedSyntax = [
  {
    selector: 'Literal[value=/\\.Mui/], TemplateElement[value.raw=/\\.Mui/]',
    message: "Query by role, label or text instead of MUI's class names (mui.com/material-ui/guides/testing).",
  },
  {
    selector: 'CallExpression[callee.property.name=/^toMatch(Inline)?Snapshot$/]',
    message: 'Assert on behavior instead of snapshots (mui.com/material-ui/guides/testing).',
  },
]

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
      'no-restricted-syntax': ['error', ...muiRestrictedSyntax],
    },
  },
  {
    // A later no-restricted-syntax entry replaces the earlier one, so tests repeat the app's selectors.
    files: ['**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', ...muiRestrictedSyntax, ...muiTestRestrictedSyntax],
    },
  },
)
