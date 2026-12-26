import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', '.playwright-cli/**/*', 'cloudflare-worker/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
