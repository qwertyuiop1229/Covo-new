export const reportReasons = { harassment: '嫌がらせ', spam: 'スパム・詐欺', harmful: '危険または不適切な内容', other: 'その他' } as const;
export const reportStates = { open: '未対応', reviewing: '確認中', closed: '対応済み' } as const;
export const reportPermissions = { read: 'global.reports.read', manage: 'global.reports.manage' } as const;

export type ReportReason = keyof typeof reportReasons;
export type ReportState = keyof typeof reportStates;
export type ReportRoom = { kind: 'dm'; thread: string } | { kind: 'mls'; server: string; channel: string };
export type ReportMessage = { id: string; author: string; excerpt: string };
export type ReportInput = { room: ReportRoom; reason: ReportReason; target: ReportMessage; context: ReportMessage[] };
export type ReportReceipt = { id: string; duplicate: boolean };
export type ReportSummary = {
  id: string; kind: ReportRoom['kind']; reason: ReportReason; createdAt: number;
  status: ReportState; revision: number;
};
export type ReportPage = { entries: ReportSummary[]; next: string | null };
export type ReportActivity = { at: number; actor: string; action: 'opened' }
  | { at: number; actor: string; action: 'updated'; status: ReportState };
export type ReportDetail = ReportSummary & ReportInput & { reporter: string; history: ReportActivity[] };
export type ReportOperation = { op: 'list'; after?: string; status?: ReportState }
  | { op: 'open'; id: string }
  | { op: 'update'; id: string; revision: number; status: ReportState };
