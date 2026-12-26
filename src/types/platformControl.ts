import { recoverySupportPermission } from './recoverySupport';
import { storageReadPermission, storageFilePermission, storageDeletePermission } from './platformStorage';
import { operationsPermission } from './serviceOperations';
import { accessPermissions } from './accountAccess';
import { reportPermissions } from './reports';
import { diagnosticPermissions } from './platformDiagnostics';

export const platformPermissions = {
  [recoverySupportPermission]: '復旧支援の状態確認',
  [storageReadPermission]: 'ストレージ使用状況の閲覧',
  [storageFilePermission]: 'ストレージの画像を開く・保存する',
  [storageDeletePermission]: 'ストレージのファイルを削除する',
  [operationsPermission]: 'サービス運用の管理',
  [accessPermissions.registration]: '登録申請の承認・却下',
  [accessPermissions.accounts]: 'アカウントの利用制限',
  [reportPermissions.read]: '通報の閲覧',
  [reportPermissions.manage]: '通報の対応状況の変更',
  [diagnosticPermissions.list]: '診断情報の閲覧',
  [diagnosticPermissions.export]: '診断レポートの出力',
  [diagnosticPermissions.status]: '診断の対応状況の変更',
  'global.servers.list': 'サーバー一覧',
  'global.messages.delete': '投稿の運営削除',
  'global.roles.manage': '運営権限の管理',
  'global.audit.read': '監査ログの閲覧',
  'global.servers.manage': 'サーバー設定の変更',
  'global.servers.suspend': 'サーバーの停止・解除',
  'global.channels.manage': 'チャンネルの運営管理',
  'global.serverRoles.manage': 'サーバーロールの運営管理',
  'global.serverMembers.manage': 'サーバーメンバーの運営管理',
  'global.servers.delete': 'サーバーの運営削除',
} as const;

export type PlatformPermission = keyof typeof platformPermissions;
export type PlatformCapabilities = { canList: boolean; canManageGrants: boolean; canReadAudit: boolean;
  canInspectRecovery?: boolean; canReadStorage?: boolean; canManageOperations?: boolean; canManageRegistration?: boolean; canRestrictAccounts?: boolean;
  canReadReports?: boolean; canManageReports?: boolean;
  canReadDiagnostics?: boolean; canExportDiagnostics?: boolean; canManageDiagnostics?: boolean };
export type PlatformGrantSnapshot = { active: boolean; owner: boolean; permissions: string[]; revision: number };
export type PlatformGrantView = PlatformGrantSnapshot & {
  uid: string; displayName: string; hasGrant: boolean; canChangeOwner: boolean;
  readOnly?: boolean;
  assignablePermissions: PlatformPermission[];
};
export type PlatformGrantChange = {
  requestId: string; expectedRevision: number; active: boolean; owner: boolean;
  permissions: PlatformPermission[]; reason: string;
};

export type PlatformServerOverview = { name: string; description: string; accentColor: string };
export type PlatformServerState = PlatformServerOverview & { suspended: boolean; revision: number };
export type PlatformServerChange = {
  requestId: string; reason: string; expected: PlatformServerState;
  change: { type: 'overview'; overview: PlatformServerOverview } | { type: 'suspension'; suspended: boolean };
};
export type AuditAction = 'platformStorageDeleted' | 'platformGrantChanged' | 'messageRemoved' | 'platformServerChanged' | 'platformServerAdministration' | 'accountAccessChanged' | 'registrationChanged' | 'serviceOperationsChanged' | 'recoverySupportViewed';
type AuditCommon = { id: string; at: number; actorId: string | null; targetId: string | null; reason: string | null };
export type AuditEntry = AuditCommon & (
  | { action: 'platformStorageDeleted'; kind: string; file?: string }
  | { action: 'messageRemoved'; serverId: string | null; channelId: string | null }
  | { action: 'platformGrantChanged'; before: PlatformGrantSnapshot | null; after: PlatformGrantSnapshot | null }
  | { action: 'platformServerChanged'; serverId: string | null; fields: string[]; suspended: boolean | null }
  | { action: 'accountAccessChanged'; operation: string | null; mode: string | null; feature: string | null; hours: number | null }
  | { action: 'recoverySupportViewed' }
  | { action: 'serviceOperationsChanged'; fields: string[] }
  | { action: 'registrationChanged'; operation: string | null; mode: string | null; feature: string | null; hours: number | null }
  | { action: 'platformServerAdministration'; serverId: string | null; operation: string | null }
);
export type PlatformAuditPage = { entries: AuditEntry[]; next: string | null };
