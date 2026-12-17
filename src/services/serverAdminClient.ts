import {hasLoginProof} from '../sessionAdmission';
import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import type { ServerRole } from '../types/covo';
import { lifecycleConfigured, securityEndpoint } from './deviceLifecycleClient';

type Operation =
  | { op: 'saveRole'; role: ServerRole }
  | { op: 'deleteRole'; roleId: string; revision: number }
  | { op: 'assignRoles'; target: string; roleIds: string[]; expectedRoleIds: string[] }
  | { op: 'kick' | 'ban' | 'unban'; target: string }
  | { op: 'timeout'; target: string; minutes: number }
  | { op: 'channelAccess'; channel: string; roleId: string | null }
  | { op: 'deleteChannel'; channel: string }
  | { op: 'moderateMessage' | 'platformModerateMessage'; channel: string; target: string; reason: string }
  | { op: 'createThread'; parent: string; name: string };

export async function updateServerAdministration(user: User, server: string, action: Operation) {
  if (!lifecycleConfigured || auth.currentUser !== user || !hasLoginProof(user)) throw new Error('管理APIに接続できません。');
  const token = await user.getIdToken();
  if (auth.currentUser !== user) throw new Error('ログイン状態が変わりました。');
  const response = await fetch(securityEndpoint('servers/' + encodeURIComponent(server) + '/admin'), {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(action), credentials: 'omit', cache: 'no-store', redirect: 'error',
  });
  if (!response.ok) {
    if (response.status === 403) throw new Error('この操作を行う権限がありません。');
    if (response.status === 409) throw new Error('状態が変わったか、操作の上限に達しました。画面を確認してください。');
    if (response.status === 429) throw new Error('少し待ってからもう一度お試しください。');
    throw new Error('サーバー管理の操作を確定できませんでした。');
  }
}
