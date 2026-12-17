import React from 'react';
import type { AvatarDecorationId, User, UserStatus } from '../types/covo';

export const StatusIndicator: React.FC<{
  status: UserStatus;
  size?: 'sm' | 'md' | 'lg';
  ringColor?: string;
}> = ({ status, size = 'sm', ringColor = 'var(--dc-bg-sidebar)' }) => {
  const dim = size === 'lg' ? 16 : size === 'md' ? 11 : 9;
  const borderW = size === 'lg' ? 3 : 2;

  return (
    <span
      className="absolute bottom-0 right-0 rounded-full flex items-center justify-center shrink-0 transition-colors"
      style={{
        width: dim + borderW * 2,
        height: dim + borderW * 2,
        backgroundColor: ringColor,
      }}
      aria-hidden="true"
    >
      {status === 'online' && (
        <span
          className="rounded-full"
          style={{ width: dim, height: dim, backgroundColor: 'var(--dc-green)' }}
        />
      )}
      {status === 'idle' && (
        <span
          className="rounded-full relative overflow-hidden"
          style={{ width: dim, height: dim, backgroundColor: 'var(--dc-yellow)' }}
        >
          <span
            className="absolute rounded-full"
            style={{
              width: dim * 0.72,
              height: dim * 0.72,
              top: -dim * 0.12,
              left: -dim * 0.12,
              backgroundColor: ringColor,
            }}
          />
        </span>
      )}
      {status === 'dnd' && (
        <span
          className="rounded-full flex items-center justify-center"
          style={{ width: dim, height: dim, backgroundColor: 'var(--dc-red)' }}
        >
          <span
            className="rounded-full"
            style={{
              width: dim * 0.62,
              height: Math.max(2, dim * 0.22),
              backgroundColor: ringColor,
            }}
          />
        </span>
      )}
      {status === 'offline' && (
        <span
          className="rounded-full flex items-center justify-center"
          style={{ width: dim, height: dim, backgroundColor: 'var(--dc-offline)' }}
        >
          <span
            className="rounded-full"
            style={{
              width: dim * 0.48,
              height: dim * 0.48,
              backgroundColor: ringColor,
            }}
          />
        </span>
      )}
    </span>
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
  const [imgFailed, setImgFailed] = React.useState(false);
  const safeName = (user?.displayName || user?.username || 'Covo').trim() || 'C';
  const initials = safeName.slice(0, 1).toUpperCase();
  const activeDeco = decorationOverride ?? user?.avatarDecoration;
  const decoClass = !speaking ? getDecorationClass(activeDeco) : '';
  const avatarUrl = user?.avatarUrl;
  const avatarColor = user?.avatarColor || '#5865F2';
  const status: UserStatus = user?.status ?? 'offline';

  React.useEffect(() => {
    setImgFailed(false);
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
      {avatarUrl && !imgFailed ? (
        <img
          src={avatarUrl}
          alt={safeName}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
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
