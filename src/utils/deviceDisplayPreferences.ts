import type { AppSettings } from '../types/covo';

const storageKey = 'covo:device-display-preferences';

export function pickDeviceDisplayPreferences(settings: AppSettings) {
  const { bubbleMessageMode, compactMessageMode, messageGroupSpacing, bottomSpacing, zoomLevel, enterToSend, unreadBadge } = settings;
  return { bubbleMessageMode, compactMessageMode, messageGroupSpacing, bottomSpacing, zoomLevel, enterToSend, unreadBadge };
}

function validInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

export function loadDeviceDisplayPreferences(defaults: AppSettings): AppSettings {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return defaults;
    const saved = JSON.parse(raw) as Partial<Record<keyof ReturnType<typeof pickDeviceDisplayPreferences>, unknown>>;
    return {
      ...defaults,
      bubbleMessageMode: saved.bubbleMessageMode === true,
      compactMessageMode: saved.bubbleMessageMode === true ? false : typeof saved.compactMessageMode === 'boolean' ? saved.compactMessageMode : defaults.compactMessageMode,
      messageGroupSpacing: validInteger(saved.messageGroupSpacing, 0, 48) ? saved.messageGroupSpacing : defaults.messageGroupSpacing,
      bottomSpacing: validInteger(saved.bottomSpacing, -16, 24) ? saved.bottomSpacing : defaults.bottomSpacing,
      zoomLevel: validInteger(saved.zoomLevel, 85, 115) ? saved.zoomLevel : defaults.zoomLevel,
      enterToSend: typeof saved.enterToSend === 'boolean' ? saved.enterToSend : defaults.enterToSend,
      unreadBadge: typeof saved.unreadBadge === 'boolean' ? saved.unreadBadge : defaults.unreadBadge,
    };
  } catch {
    return defaults;
  }
}

export function saveDeviceDisplayPreferences(settings: AppSettings) {
  try {
    const next = JSON.stringify(pickDeviceDisplayPreferences(settings));
    if (localStorage.getItem(storageKey) !== next) localStorage.setItem(storageKey, next);
  } catch {
    // Preferences still apply for the current session when browser storage is unavailable.
  }
}
