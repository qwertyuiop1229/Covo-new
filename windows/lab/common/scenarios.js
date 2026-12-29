// Synthetic labels only. An account, room and membership period form one scope.
const channel = 'me/team/general/1', dm = 'me/dm/peer/1';
const other = 'second/team/general/1', rejoined = 'me/team/general/2';
const message = (id, seq, scope = channel) => ({ id, seq, scope });
const A = message('A', 1), B = message('B', 2), C = message('C', 3);
const D = message('D', 1, dm), E = message('A', 1, other), F = message('A', 1, rejoined);
const step = (action, post, remaining, route = null) => ({
  action, ...post, remaining, route
});
const setup = [
  step('post', A, ['A']), step('post', B, ['A','B']),
  step('post', C, ['A','B','C']), step('post', D, ['A','B','C','D'])
];
const standard = [
  ...setup, step('remove', B, ['A','C','D']), step('read', A, ['C','D']),
  step('remoteRead', C, ['D']), step('activate', D, ['D'], dm),
  step('read', D, [])
];
globalThis.covoCases = {
  channel: standard,
  direct: standard.map(e => ({...e, scope:e.scope === dm ? channel : dm, route:e.route ? channel : null})),
  delayed: [
    step('remove', B, []), step('post', B, []), step('remoteRead', A, []),
    step('post', A, []), step('post', C, ['C']), step('post', C, ['C']),
    step('editHint', C, ['C']), step('read', A, ['C']),
    step('activate', B, ['C']), step('activate', C, ['C'], channel),
    step('dismiss', C, []), step('post', C, [])
  ],
  offline: [
    ...setup, step('disconnect', D, ['A','B','C','D']),
    step('remoteRead', A, ['A','B','C','D']), step('remove', B, ['A','B','C','D']),
    step('reconnect', D, ['C','D']), step('post', B, ['C','D']),
    step('restart', C, ['C','D']), step('revoke', C, ['D']),
    step('activate', C, ['D']), step('post', C, ['D'])
  ],
  isolation: [
    step('post', A, ['A']), step('post', E, ['A','second:A']),
    step('post', F, ['A','second:A','rejoined:A']),
    step('read', A, ['second:A','rejoined:A']),
    step('remove', F, ['second:A']), step('activate', E, ['second:A'], other),
    step('revoke', E, [])
  ]
};
