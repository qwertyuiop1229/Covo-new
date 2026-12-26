export type AccountDeletionState = { stage: 'ready' | 'data' | 'auth' | 'self-delete' | 'complete'; revision: number };
export const accountDeletionConfirmation = 'アカウントを削除';
