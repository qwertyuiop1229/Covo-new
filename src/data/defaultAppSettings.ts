import type { AppSettings } from '../types/covo';

export const INITIAL_APP_SETTINGS: AppSettings = {
  compactMessageMode: false,
  messageGroupSpacing: 16,
  bubbleMessageGroupSpacing: 3,
  bottomSpacing: 0,
  zoomLevel: 100,
  reduceMotion: false,
  showEmbeds: true,
  enterToSend: true,
  desktopNotif: true,
  unreadBadge: true,
  soundNotif: true,
};

export function getMessageGroupSpacing(settings: AppSettings): number {
  const spacing = settings.messageGroupSpacing;
  if (!settings.bubbleMessageMode) return spacing;
  const bubbleSpacing = settings.bubbleMessageGroupSpacing;
  if (typeof bubbleSpacing === 'number' && Number.isInteger(bubbleSpacing) && bubbleSpacing >= 0 && bubbleSpacing <= 48) {
    return bubbleSpacing;
  }
  return 3;
}
