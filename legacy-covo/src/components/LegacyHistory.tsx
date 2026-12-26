import { useEffect, useState } from 'react';
import { collection, limit, onSnapshot, orderBy, query, startAfter, type QueryDocumentSnapshot } from 'firebase/firestore';
import { ChatEmojiText } from './ChatEmojiPicker';
import { db } from '../firebase';

export function LegacyHistory({ path }: { path: string }) {
  const [open, setOpen] = useState(false);
  return <details className="covo-section text-sm" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer">暗号化前の履歴</summary>
    {open && <HistoryPage key={path} path={path} />}
  </details>;
}

function HistoryPage({ path }: { path: string }) {
  const [cursors, setCursors] = useState<QueryDocumentSnapshot[]>([]);
  const [rows, setRows] = useState<QueryDocumentSnapshot[]>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const after = cursors.at(-1);
  useEffect(() => {
    let live = true;
    const page = query(collection(db, path), orderBy('createdAt', 'desc'), ...(after ? [startAfter(after)] : []), limit(20));
    const stop = onSnapshot(page, { includeMetadataChanges: true }, (snapshot) => {
      if (live && !snapshot.metadata.fromCache) setRows(snapshot.docs);
    }, () => { if (live) { setRows(undefined); setError(true); } });
    return () => { live = false; stop(); };
  }, [path, after, retry]);
  function change(next: QueryDocumentSnapshot[]) {
    setRows(undefined); setError(false); setCursors(next);
  }
  return <div className="mt-2 grid gap-2">
    <div className="flex flex-wrap gap-2">
      {rows?.length === 20 && <button type="button" className="covo-secondary" onClick={() => change([...cursors, rows[19]])}>以前の20件</button>}
      {after && <button type="button" className="covo-secondary" onClick={() => change(cursors.slice(0, -1))}>新しい20件</button>}
    </div>
    {error ? <button type="button" className="covo-secondary" onClick={() => { setError(false); setRetry((n) => n + 1); }}>履歴の取得を再試行</button>
      : !rows ? <span role="status">読み込み中…</span> : !rows.length ? <p>これより前の履歴はありません。</p>
      : rows.slice().reverse().map((row) => <p key={row.id} className="whitespace-pre-wrap break-words"><ChatEmojiText text={String(row.data().content ?? '')} /></p>)}
  </div>;
}
