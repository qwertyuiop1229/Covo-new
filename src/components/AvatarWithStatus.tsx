import React from 'react';
import type { AvatarDecorationId, User, UserStatus } from '../types/covo';

export const StatusIndicator: React.FC<{
  status: UserStatus;
  size?: 'sm' | 'md' | 'lg';
  ringColor?: string;
}> = ({ status, size = 'sm', ringColor = 'var(--dc-bg-sidebar)' }) => {
  const dim = size === 'lg' ? 22 : size === 'md' ? 15 : 13;
  const fill = { online: 'var(--dc-green)', idle: 'var(--dc-yellow)', dnd: 'var(--dc-red)', offline: 'var(--dc-offline)' }[status];
  return (
    <svg className="covo-status-dot absolute bottom-0 right-0" width={dim} height={dim} viewBox="0 0 16 16"
      aria-hidden="true" focusable="false" data-status={status}>
      <circle cx="8" cy="8" r="8" fill={ringColor} />
      {status === "idle" ? <path d="M7 3a4.6 4.6 0 0 0 6 6A5 5 0 1 1 7 3Z" fill={fill} />
        : <circle cx="8" cy="8" r="5.25" fill={fill} />}
      {status === "offline" && <circle cx="8" cy="8" r="2.65" fill={ringColor} />}
      {status === "dnd" && <rect x="4.6" y="7" width="6.8" height="2" rx="1" fill={ringColor} />}
    </svg>
  );
};

function getDecorationClass(deco?: AvatarDecorationId): string {
  switch (deco) {
    case 'neon':
      return 'dc-deco-neon';
    case 'sakura':
      return 'dc-deco-sakura';
    case 'aurora':
      return 'dc-deco-aurora';
    case 'gold':
      return 'dc-deco-gold';
    case 'frost':
    case 'orbit':
    case 'tide':
    case 'prism':
      return 'dc-deco-' + deco;
    default:
      return '';
  }
}

interface AvatarWithStatusProps {
  user?: User | null;
  size?: number;
  showStatus?: boolean;
  statusSize?: 'sm' | 'md' | 'lg';
  ringColor?: string;
  speaking?: boolean;
  decorationOverride?: AvatarDecorationId;
}

export const AvatarWithStatus: React.FC<AvatarWithStatusProps> = ({
  user,
  size = 32,
  showStatus = true,
  statusSize = 'sm',
  ringColor = 'var(--dc-bg-sidebar)',
  speaking = false,
  decorationOverride,
}) => {
  const [failedUrl, setFailedUrl] = React.useState<string>();
  const safeName = (user?.displayName || user?.username || 'Covo').trim() || 'C';
  const initials = safeName.slice(0, 1).toUpperCase();
  const activeDeco = decorationOverride ?? user?.avatarDecoration;
  const decoClass = !speaking ? getDecorationClass(activeDeco) : '';
  const avatarUrl = user?.avatarUrl;
  const avatarColor = user?.avatarColor || '#5865F2';
  const status: UserStatus = user?.status ?? 'offline';

  React.useEffect(() => {
    setFailedUrl(undefined);
  }, [avatarUrl]);

  return (
    <div
      className={`relative inline-flex items-center justify-center shrink-0 rounded-full transition-shadow ${decoClass}`}
      style={{
        width: size,
        height: size,
        boxShadow: speaking ? '0 0 0 2px var(--dc-green)' : undefined,
      }}
    >
      {avatarUrl && avatarUrl !== failedUrl ? (
        <img
          src={avatarUrl}
          alt={safeName}
          referrerPolicy="no-referrer"
          key={avatarUrl}
          onError={() => setFailedUrl(avatarUrl)}
          className="w-full h-full rounded-full object-cover"
        />
      ) : (
        <div
          className="w-full h-full rounded-full flex items-center justify-center font-semibold text-white"
          style={{
            backgroundColor: avatarColor,
            fontSize: Math.max(11, Math.round(size * 0.42)),
          }}
        >
          {initials}
        </div>
      )}
      {showStatus && (
        <StatusIndicator status={status} size={statusSize} ringColor={ringColor} />
      )}
    </div>
  );
};
