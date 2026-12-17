export const recoverySupportPermission = 'global.recovery.inspect';
export type RecoverySupportSummary = {
  account: 'registered' | 'deleting';
  devices: 'managed' | 'legacy' | 'none';
  activeDevices: number;
  revokedDevices: number;
  backup: 'configured' | 'absent' | 'unknown';
};
