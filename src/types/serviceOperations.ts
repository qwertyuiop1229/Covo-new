export const operationsPermission = 'global.operations.manage';
export const maintenanceLabels = {
  all: 'アプリ全体', registration: '新規申請の受付', send: 'メッセージ送信', attachment: 'ファイルの新規送信', serverCreate: '新規サーバー作成',
} as const;
export const rolloutLabels = { dm: 'ダイレクトメッセージ', groups: 'サーバーのチャット', attachments: '添付ファイル', reports: '通報' } as const;
export const releaseLabels = { all: '利用承認済みの全員', test: 'リスト内のアカウントだけ', except: 'リスト外のアカウントだけ', off: '公開停止' } as const;
export const maintenanceAudienceLabels = { all: '全員を停止', only: 'リスト内のアカウントだけ停止', except: 'リスト外のアカウントだけ停止' } as const;
export type MaintenanceAudience = keyof typeof maintenanceAudienceLabels;

export type MaintenanceKey = keyof typeof maintenanceLabels;
export type RolloutKey = keyof typeof rolloutLabels;
type Release = keyof typeof releaseLabels;
export type NoticeWindow = { start: number; end: number; audience: 'all' | 'test' };
export type ServiceNotice = NoticeWindow & { title: string; text: string };
export type ServicePolicy = {
  revision: number;
  maintenanceUntil?: number | null;
  serverNow?: number;
  maintenance: Record<MaintenanceKey, boolean>;
  rollout: Record<RolloutKey, Release>;
};
export type ServiceStatus = ServicePolicy & { notice: NoticeWindow | null };
export type ServiceOperations = ServicePolicy & { testers: string[]; maintenanceAudience?: MaintenanceAudience; admissionSyncPending?: boolean; notice: ServiceNotice | null };
export type EffectiveServiceStatus = ServiceStatus & { tester: boolean };

export function defaultServiceStatus(): ServiceStatus {
  return {
    revision: 0, notice: null,
    maintenance: { all: false, registration: false, send: false, attachment: false, serverCreate: false },
    rollout: { dm: 'all', groups: 'all', attachments: 'all', reports: 'all' },
  };
}

export function isFeatureReleased(status: EffectiveServiceStatus | undefined, feature: RolloutKey) {
  const mode = status?.rollout[feature] ?? 'all';
  return mode === 'all' || (mode === 'test' && status?.tester === true) || (mode === 'except' && status?.tester === false);
}
