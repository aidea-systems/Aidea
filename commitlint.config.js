export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [
      2,
      'always',
      [
        'core',
        'financial',
        'coffee-shop',
        'construction',
        'inventory',
        'api',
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
