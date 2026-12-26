import React, { useEffect, useState } from 'react';

/**
 * Keeps a nullable value mounted briefly while transitioning out so every
 * popover, modal, context menu, and toast animates smoothly on close too.
 */
export function useAnimatedValue<T>(
  value: T | null | undefined,
  exitDurationMs: number = 140,
): { rendered: T | null; isExiting: boolean } {
  const [rendered, setRendered] = useState<T | null>(value ?? null);
  const [isExiting, setIsExiting] = useState(false);

  useEffect(() => {
    if (value !== null && value !== undefined) {
      setRendered(value);
      setIsExiting(false);
      return;
    }

    if (rendered === null) {
      return;
    }

    setIsExiting(true);
    const timer = window.setTimeout(() => {
      setRendered(null);
      setIsExiting(false);
    }, exitDurationMs);

    return () => window.clearTimeout(timer);
    // Intentionally omit `rendered` from deps so setting rendered=null doesn't re-trigger
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, exitDurationMs]);

  return { rendered, isExiting };
}

interface AnimatedPresenceProps {
  show: boolean;
  durationMs?: number;
  children: (isExiting: boolean) => React.ReactNode;
}

export const AnimatedPresence: React.FC<AnimatedPresenceProps> = ({
  show,
  durationMs = 140,
  children,
}) => {
  const [shouldRender, setShouldRender] = useState(show);
  const [isExiting, setIsExiting] = useState(false);

  useEffect(() => {
    if (show) {
      setShouldRender(true);
      setIsExiting(false);
      return;
    }

    if (!shouldRender) {
      return;
    }

    setIsExiting(true);
    const timer = window.setTimeout(() => {
      setShouldRender(false);
      setIsExiting(false);
    }, durationMs);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, durationMs]);

  if (!shouldRender) return null;
  return <>{children(isExiting)}</>;
};
