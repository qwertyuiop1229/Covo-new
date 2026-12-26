import { WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="covo-safe-toast pointer-events-none fixed z-50 flex items-center gap-2 rounded-lg bg-[#D99B1A] px-3 py-2 text-xs font-semibold text-white shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>オフライン — キャッシュ表示中</span>
    </div>
  );
}
