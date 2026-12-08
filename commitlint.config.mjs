export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [
      2,
      'always',
      [
        'core',
        'db',
        'financial',
        'financial-api',
        'inventory',
        'org',
        'org-api',
        'catalog',
        'catalog-api',
        'till',
        'api',
        'web',
        'docs',
        'infra',
        'deps',
        'release',
      ],
    ],
    'subject-case': [0],
    'body-max-line-length': [0],
  },
};
