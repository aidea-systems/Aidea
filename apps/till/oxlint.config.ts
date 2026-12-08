import { defineConfig } from 'oxlint'

/**
 * Lint configuration of the till app. Same plugins and rules as apps/web.
 *
 * One rule is this app's own. It reads a few files of apps/web in place
 * (ADR 0021): the design system as "@/design/...", and as "@web/..." the
 * three files named below: the request helper, the API's answer types and
 * sign-in. (The first and the last bring the Supabase client,
 * data/api/supabase.ts, with them.) Nothing else of apps/web may be
 * imported, by that name or by a relative path, so that the till never comes
 * to depend on the web app's screens or its data.
 */
const ONLY_THESE_FROM_WEB = ['@web/data/api/http', '@web/data/api/types', '@web/data/repositories/session']

export default defineConfig({
  plugins: ['react', 'typescript', 'oxc'],
  options: { denyWarnings: true },
  rules: {
    'react/rules-of-hooks': 'error',
    'react/only-export-components': ['warn', { allowConstantExport: true }],
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            group: ['@web/*', ...ONLY_THESE_FROM_WEB.map((path) => `!${path}`)],
            message:
              'The till app reads only the design system and the sign-in and request files of apps/web. See oxlint.config.ts.',
          },
          {
            regex: '^([.][.]/)+web(/|$)',
            message: 'Reach apps/web through "@/design/..." or "@web/...", so this rule can see it.',
          },
        ],
      },
    ],
  },
})
