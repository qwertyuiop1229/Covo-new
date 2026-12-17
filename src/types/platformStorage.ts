export const storageReadPermission = 'global.storage.read';

export type StorageEntry = {
  id: string;
  bytes: number | null;
  storedAt: number | null;
  expiresAt: number | null;
  format: 'aes-gcm-v1' | 'unknown';
};
export type StoragePage = {
  entries: StorageEntry[];
  next: string | null;
  observedAt: number;
};
