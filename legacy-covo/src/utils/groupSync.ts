export function nextGroupSyncDelay({
  pending, signalAvailable, deviceAvailable, needsReconciliation,
}: Record<'pending' | 'signalAvailable' | 'deviceAvailable' | 'needsReconciliation', boolean>) {
  if (pending) return 0;
  if (!signalAvailable) return 2500;
  if (needsReconciliation || !deviceAvailable) return 15_000;
  return undefined;
}

export function groupSyncRetryDelay(failures: number, signalAvailable: boolean, random = Math.random()) {
  const ceiling = Math.min(30_000, (signalAvailable ? 15_000 : 2500) * 2 ** (failures - 1));
  return Math.round(ceiling * (0.8 + random * 0.2));
}
