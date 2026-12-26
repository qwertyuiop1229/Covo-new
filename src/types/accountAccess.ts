import type {InvitationApplication} from '../crypto/invitation';
export const accessPermissions = { registration: 'global.registration.manage', accounts: 'global.accounts.restrict' } as const;
export const registrationModes = { closed:'受付停止', approval:'承認制' } as const;
export const accountModes = { active: '利用可能', suspended: '一時停止', banned: '無期限停止', locked: '緊急ロック' } as const;
export const restrictedFeatures = { send: 'メッセージ送信', friend: 'フレンド申請', invite: 'サーバー招待の発行', attachment: 'ファイル送信' } as const;

export type RegistrationMode = keyof typeof registrationModes;
export type AccountMode = keyof typeof accountModes;
export type RestrictedFeature = keyof typeof restrictedFeatures;
export type AccountRestrictions = {
  deleting?: true;
  sessionsRevokedThrough?: number;
  revision: number; mode: AccountMode; until: number; warning: string;
  limits: Partial<Record<RestrictedFeature, number>>;
};
export { isAccountUnavailable } from '../utils/accountStatus';
export type AccessStatus = {
  mode: RegistrationMode;
  admitted: boolean;
  restrictions: AccountRestrictions;
  requested: boolean; rejected?: boolean; devicePrepared?:boolean;
};
export type RegistrationSettings = { mode: RegistrationMode; revision: number; applications: InvitationApplication[] };
