import { useEffect, useState } from 'react';

const minute = 60;
const hour = 60 * minute;
const day = 24 * hour;
const month = 30 * day;
const year = 365 * day;
const absolute = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });

function relative(elapsed: number): [label: string, next: number] {
  if (elapsed < minute) return [elapsed < 5 ? 'たった今' : '数秒前', elapsed < 5 ? 5 : minute];
  const [unit, label]: [number, string] = elapsed >= year ? [year, '年'] : elapsed >= month ? [month, 'か月']
    : elapsed >= day ? [day, '日'] : elapsed >= hour ? [hour, '時間'] : [minute, '分'];
  const whole = Math.floor(elapsed / unit);
  return [`${whole}${label}前`, Math.min((whole + 1) * unit, elapsed < year ? year : Infinity)];
}

const updates = new Map<() => void, number>();
let timer: number | undefined;
function schedule() {
  window.clearTimeout(timer);
  if (!updates.size || document.hidden) return;
  const now = Date.now();
  const next = Math.min(...updates.values());
  timer = window.setTimeout(() => {
    const current = Date.now();
    for (const [refresh, at] of [...updates]) if (at <= current) refresh();
    schedule();
  }, Math.max(20, Math.min(next - now, 2147483647)));
}
const visibility = () => {
  if (!document.hidden) for (const refresh of updates.keys()) refresh();
  schedule();
};

export function LastOnline({ seconds, compact = false, inline = false }: { seconds: number; compact?: boolean; inline?: boolean }) {
  const captured = seconds * 1000;
  const [now, setNow] = useState(Date.now);
  const [label] = relative(Math.max(0, Math.floor((now - captured) / 1000)));
  useEffect(() => {
    function refresh() {
      const current = Date.now();
      const [, next] = relative(Math.max(0, Math.floor((current - captured) / 1000)));
      updates.set(refresh, captured + next * 1000);
      setNow(current);
    }
    if (!updates.size) document.addEventListener('visibilitychange', visibility);
    refresh();
    schedule();
    return () => {
      updates.delete(refresh);
      if (!updates.size) document.removeEventListener('visibilitychange', visibility);
      schedule();
    };
  }, [captured]);
  return <time className={inline ? 'shrink-0 whitespace-nowrap' : `block text-[11px] leading-tight text-[var(--dc-text-muted)] ${compact ? 'ml-auto shrink-0 whitespace-nowrap' : 'truncate'}`}
    dateTime={new Date(captured).toISOString()} title={'最終オンライン ' + absolute.format(captured)}>
    {compact ? label : label + 'にオンライン'}
  </time>;
}
