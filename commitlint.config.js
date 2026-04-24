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
    'subject-case': [2, 'always', 'sentence-case'],
    'body-max-line-length': [0],
  },
};
