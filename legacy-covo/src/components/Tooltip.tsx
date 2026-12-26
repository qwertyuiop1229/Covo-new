import React, { useState, useRef, useLayoutEffect, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useAnimatedValue } from './AnimatedPresence';
import { computeTooltipPosition, type RectLike } from '../utils/covoLogic';

interface TooltipProps {
  label: string;
  side?: 'top' | 'bottom' | 'left' | 'right';
  children: React.ReactElement;
  disabled?: boolean;
}

export const Tooltip: React.FC<TooltipProps> = ({
  label,
  side = 'top',
  children,
  disabled = false,
}) => {
  const [triggerRect, setTriggerRect] = useState<RectLike | null>(null);
  const { rendered: activeRect, isExiting } = useAnimatedValue<RectLike>(triggerRect, 95);
  const [placedPos, setPlacedPos] = useState<{ left: number; top: number } | null>(null);
  const timerRef = useRef<number | null>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleEnter = (e: React.MouseEvent<HTMLElement>) => {
    if (disabled || !label) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const snapshot: RectLike = {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };

    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setPlacedPos(null);
      setTriggerRect(snapshot);
    }, 65);
  };

  const handleLeave = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setTriggerRect(null);
  };

  useLayoutEffect(() => {
    if (!activeRect || !tooltipRef.current) return;
    const box = tooltipRef.current.getBoundingClientRect();
    const { left, top } = computeTooltipPosition(
      activeRect,
      box.width,
      box.height,
      side,
      window.innerWidth,
      window.innerHeight,
      8,
      10,
    );
    setPlacedPos({ left, top });
  }, [activeRect, side, label]);

  const childProps = children.props as Record<string, unknown>;

  const cloned = React.cloneElement(children, {
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => {
      handleEnter(e);
      if (typeof childProps.onMouseEnter === 'function') {
        (childProps.onMouseEnter as (ev: React.MouseEvent<HTMLElement>) => void)(e);
      }
    },
    onMouseLeave: (e: React.MouseEvent<HTMLElement>) => {
      handleLeave();
      if (typeof childProps.onMouseLeave === 'function') {
        (childProps.onMouseLeave as (ev: React.MouseEvent<HTMLElement>) => void)(e);
      }
    },
    onMouseDown: (e: React.MouseEvent<HTMLElement>) => {
      handleLeave();
      if (typeof childProps.onMouseDown === 'function') {
        (childProps.onMouseDown as (ev: React.MouseEvent<HTMLElement>) => void)(e);
      }
    },
  } as Record<string, unknown>);

  return (
    <>
      {cloned}
      {activeRect &&
        createPortal(
          <div
            ref={tooltipRef}
            role="tooltip"
            className="fixed z-[110] pointer-events-none"
            style={{
              left: placedPos ? `${placedPos.left}px` : '-9999px',
              top: placedPos ? `${placedPos.top}px` : '-9999px',
              visibility: placedPos ? 'visible' : 'hidden',
            }}
          >
            <div
              className={`${
                isExiting ? 'animate-dc-tooltip-out' : 'animate-dc-tooltip'
              } dc-floating-surface px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap border`}
              style={{
                color: 'var(--dc-text-primary)',
              }}
            >
              {label}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
};
