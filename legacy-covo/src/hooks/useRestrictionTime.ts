import { useEffect, useState } from 'react';
import type { AccountRestrictions } from '../types/accountAccess';

// Only the displayed deadline changes here. The server still decides access.
export function useRestrictionTime(value?: AccountRestrictions) {
  const [, refresh] = useState(0);
  const now = Date.now();
  const next = Math.min(...[value?.mode === 'suspended' ? value.until : 0, ...Object.values(value?.limits ?? {})]
    .filter((time) => time > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    let timer: number | undefined;
    const check = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const delay = next - Date.now();
      if (delay <= 0) refresh((n) => n + 1);
      else timer = window.setTimeout(check, Math.min(delay, 2_147_483_647));
    };
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pageshow', check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    };
  }, [next]);
  return now;
}
