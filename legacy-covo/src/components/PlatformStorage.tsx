import { HardDrive } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { PlatformControlError, requestPlatformWithTimeout as requestPlatform } from '../services/platformControlClient';
import type { StorageEntry, StoragePage } from '../types/platformStorage';

const date = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
const number = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 2 });

function size(bytes: number) {
  if (bytes < 1024) return number.format(bytes) + ' B';
  if (bytes < 1024 * 1024) return number.format(bytes / 1024) + ' KiB';
  return number.format(bytes / (1024 * 1024)) + ' MiB';
}

export function PlatformStorage({ user }: { user: User }) {
  const [query, setQuery] = useState<{ cursor?: string }>({});
  const [page, setPage] = useState<StoragePage>();
  const [seen, setSeen] = useState<Map<string, StorageEntry>>(new Map());
  const [retryPage, setRetryPage] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void requestPlatform<StoragePage>(user, 'storage', controller.signal, { op: 'list', ...query }).then((result) => {
      if (controller.signal.aborted) return;
      setPage(result);
      setSeen((existing) => {
        const next = new Map(existing);
        for (const entry of result.entries) next.set(entry.id, entry);
        return next;
      });
    }).catch((failure) => {
      if (controller.signal.aborted) return;
      if (failure instanceof PlatformControlError && (failure.status === 401 || failure.status === 403)) {
        setSeen(new Map());
        setPage(undefined);
        setError('ストレージの閲覧権限がありません。');
      } else if (failure instanceof PlatformControlError && failure.status === 400 && query.cursor) {
        setError('一覧の続きが取得できませんでした。最初のページから確認してください。');
      } else {
        setRetryPage(!!query.cursor);
        setError('一覧を読み込めませんでした。接続とストレージの稼働状況を確認してください。');
      }
    });
    return () => controller.abort();
  }, [user, query]);

  function load(cursor?: string) {
    setRetryPage(false);
    if (!cursor) setSeen(new Map());
    setError('');
    setPage(undefined);
    setQuery({ cursor });
  }

  let knownBytes = 0;
  let unknownCount = 0;
  for (const entry of seen.values()) {
    if (entry.bytes === null) unknownCount++;
    else knownBytes += entry.bytes;
  }

  return <section className="covo-section min-w-0 space-y-4" aria-labelledby="platform-storage">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="platform-storage" className="flex items-center gap-2 font-bold"><HardDrive size={19} aria-hidden="true" />ストレージ</h2>
      <button type="button" className="covo-secondary min-h-11" disabled={!page && !error} onClick={() => load()}>
        {query.cursor ? '最初から確認' : '更新'}
      </button>
    </div>
    <p className="text-sm text-[var(--dc-text-secondary)]">
      暗号化された添付の容量と期限を確認できます。保存期限を迎えた添付は自動で失効します。
    </p>
    {error && <p role="alert" className="text-sm">{error}</p>}
    {retryPage && <button type="button" className="covo-secondary min-h-11" onClick={() => load(query.cursor)}>このページを再試行</button>}
    {!page && !error && <p role="status" className="text-sm">添付の一覧を取得しています…</p>}
    {page && <>
      <dl className="grid grid-cols-2 gap-3 rounded-xl border border-[var(--dc-border-subtle)] p-3 sm:grid-cols-3">
        <div><dt className="text-xs text-[var(--dc-text-secondary)]">確認したファイル</dt><dd className="font-semibold">{number.format(seen.size)} 件</dd></div>
        <div><dt className="text-xs text-[var(--dc-text-secondary)]">計測できた容量</dt><dd className="font-semibold">{size(knownBytes)}</dd></div>
        <div><dt className="text-xs text-[var(--dc-text-secondary)]">容量未記録</dt><dd className="font-semibold">{number.format(unknownCount)} 件</dd></div>
      </dl>
      <p className="text-xs text-[var(--dc-text-secondary)]">確認したページの集計 · このページの取得時刻 {date.format(page.observedAt)}</p>
      {page.entries.length > 0 ? <ul className="divide-y divide-[var(--dc-border-subtle)]">
        {page.entries.map((entry) => <li key={entry.id} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0">
            <p className="break-all text-sm font-medium">{entry.id}</p>
            <p className="text-xs text-[var(--dc-text-secondary)]">{entry.format === 'aes-gcm-v1' ? 'AES-GCM' : '保存情報未記録'}</p>
          </div>
          <div className="text-xs text-[var(--dc-text-secondary)] sm:text-right">
            <p>{entry.bytes === null ? '容量未記録' : size(entry.bytes)}{entry.storedAt !== null && ' · 保存 ' + date.format(entry.storedAt)}</p>
            <p>{entry.expiresAt === null ? '保存期限未記録' : '期限 ' + date.format(entry.expiresAt)}</p>
          </div>
        </li>)}
      </ul> : <p role="status" className="next-control-empty text-sm">{page.next ? 'このページに表示できるファイルはありません。' : '表示できるファイルはありません。'}</p>}
      {page.next && <button type="button" className="covo-secondary min-h-11" onClick={() => load(page.next!)}>次のページ</button>}
    </>}
  </section>;
}
