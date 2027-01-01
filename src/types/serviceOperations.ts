export const operationsPermission = 'global.operations.manage';
export const extraMaintenance = {
 dmSeen:'個チャの既読送信',channelSeen:'チャンネルの既読送信',dmRemove:'個チャの送信取り消し',channelRemove:'チャンネルの投稿削除',
 pinList:'チャンネルの固定一覧',activity:'投稿の反応詳細',art:'絵文字・スタンプ管理',artRead:'サーバー素材の取得',
 memberAdmin:'メンバー管理・タイムアウト',destroy:'サーバー削除',leave:'サーバー退出',invitePreview:'招待リンクの確認',
 inviteDecline:'サーバー招待の辞退',friendRemove:'フレンド解除',decline:'フレンド申請の辞退',visibility:'非表示設定の同期',
 pushSave:'プッシュ通知の新規登録',pushUpdate:'プッシュ通知設定の変更',pushTest:'テスト通知',backup:'回復コードの作成',
 dmSend:'個チャの投稿', channelSend:'チャンネルの投稿', reaction:'チャンネルのリアクション', pins:'チャンネルの固定・解除',
 friendRequests:'フレンド申請', friendAccept:'フレンド承認', invitations:'サーバー招待の発行', joining:'サーバーへの参加',
 channels:'チャンネルの作成・編集・削除', roles:'ロール設定・付与', events:'イベント管理・回答', overview:'サーバー概要の編集',
 reports:'通報の送信', profile:'プロフィールの保存', profileNote:'メモの保存', profileDetails:'共通のサーバー・フレンド',
 rename:'ユーザーIDの変更', nickname:'ニックネームの変更', folders:'サーバーの並べ替え・フォルダー',
 inbox:'受信ボックスの取得', mute:'通知ミュートの変更', readServer:'サーバーの一括既読',
 dmReaction:'個チャのリアクション',dmPins:'個チャの固定・解除', audit:'サーバー監査ログの閲覧',
 fileGet:'添付ファイルの取得', diagnostics:'診断情報の送信', typing:'入力中の表示',
} as const;
export const maintenanceLabels = {
 ...extraMaintenance,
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
  maintenance: Record<Exclude<MaintenanceKey,keyof typeof extraMaintenance>, boolean> & Partial<Record<keyof typeof extraMaintenance, boolean>>;
  rollout: Record<RolloutKey, Release>;
};
export type ServiceStatus = ServicePolicy & { notice: NoticeWindow | null };
export type ServiceOperations = ServicePolicy & { testers: string[]; maintenanceUsers?:string[]; maintenanceAudience?: MaintenanceAudience; admissionSyncPending?: boolean; notice: ServiceNotice | null };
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

export function pausedOperation(m: ServicePolicy['maintenance'],op:string,cmd?:string,kind?:string,topic?:boolean,data?:{body?:unknown;op?:string;action?:string},action?:string){
 if(op==='send'&&kind==='remove')return m.dmRemove;
 if(op==='channel'){
  if(cmd==='seen')return m.channelSeen;
  if(cmd==='remove')return m.channelRemove;
  if(cmd==='pins')return m.pinList;
  if(cmd==='activity')return m.activity;
  if(cmd==='art')return action==='get'||action==='list'?m.artRead:m.art;
 }
 if(op==='guild'){
  if(cmd==='decline')return m.inviteDecline;
  if(cmd==='kick'||cmd==='ban'||cmd==='unban'||cmd==='timeout')return m.memberAdmin;
  if(cmd==='destroy'||cmd==='leave')return m[cmd];
  if(cmd==='sharePreview'||cmd==='shareGet'||cmd==='shareList')return m.invitePreview;
 }
 if(op==='dmAction'&&cmd==='seen')return m.dmSeen;
 if(op==='relation'&&data?.action==='remove')return m.friendRemove;
 if(op==='decline'||op==='visibility')return m[op];
 if(op==='push'){
  if(data?.op==='key'||data?.op==='save')return m.pushSave;
  if(data?.op==='update')return m.pushUpdate;
  if(data?.op==='test')return m.pushTest;
 }
 if(op==='keyBackup')return m.backup;
 switch(op){
  case 'profile':case 'profileDetails':case 'rename':case 'nickname':case 'inbox':case 'mute':case 'readServer':case 'typing':return m[op];
  case 'profileNote':return data?.body!==undefined&&m.profileNote;
  case 'folder':case 'moveFolder':case 'serverOrder':return m.folders;
  case 'diagnostic':return m.diagnostics;
  case 'dmAction':return cmd==='heart'?m.dmReaction:cmd==='pin'?m.dmPins:false;
  case 'file':if(cmd==='get')return m.fileGet;
 }

 if(op==='send'&&kind==='post')return m.send||m.dmSend;
 if(op==='channel'){
  if(cmd==='publish')return m.send||m.channelSend;
  if(cmd==='like')return m.reaction;
  if(cmd==='pin')return m.pins;
 }
 if(op==='guild'){
  switch(cmd){
   case 'audit':return m.audit;
   case 'create':return m.serverCreate;
   case 'invite':case 'shareCreate':return m.invitations;
   case 'joinShared':case 'join':return m.joining;
   case 'channelAdd':return m.channels||topic&&(m.send||m.channelSend);
   case 'channelDrop':case 'channelEdit':case 'channelArrange':return m.channels;
   case 'role':case 'roleSave':case 'roleDrop':case 'grant':case 'grantBatch':return m.roles;
   case 'eventAdd':case 'eventDrop':case 'answer':return m.events;
   case 'overview':return m.overview;
  }
 }
 if(op==='invite')return m.friendRequests;
 if(op==='accept')return m.friendAccept;
 if(op==='reports')return m.reports;
 if(op==='file'&&(cmd==='put'||cmd==='status'))return m.attachment;
 return false;
}
