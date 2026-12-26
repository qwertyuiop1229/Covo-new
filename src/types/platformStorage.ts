export const storageReadPermission = 'global.storage.read';
export const storageFilePermission = 'global.storage.open';
export const storageDeletePermission = 'global.storage.delete';

export type StorageKind = 'avatar' | 'banner' | 'serverIcon' | 'emoji' | 'sticker' | 'attachment';

export type StorageEntry = {
  id: string;
  kind?: StorageKind;
  actions?: { reference: string; open: boolean; remove: boolean };
  bytes: number | null;
  storedAt: number | null;
  expiresAt: number | null;
  format: 'aes-gcm-v1' | 'image' | 'unknown';
};
export type StoragePage = {
  entries: StorageEntry[];
  next: string | null;
  observedAt: number;
};
