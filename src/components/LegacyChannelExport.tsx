import { useEffect, useRef, useState } from 'react';
import { Archive } from 'lucide-react';

type Result = { file: Blob; code: string };
export function LegacyChannelExport({ save }: { save: (signal: AbortSignal) => Promise<Result> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController>(null);
  const [result, setResult] = useState<{ url: string; code: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => () => { if (result) URL.revokeObjectURL(result.url); }, [result]);

  async function start() {
    if (controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setError('');
    setResult(undefined);
    try {
      const { file, code } = await save(request.signal);
      if (!request.signal.aborted) setResult({ url: URL.createObjectURL(file), code });
    } catch (reason) {
      if (request.signal.aborted) return;
      setError(reason instanceof Error && reason.message === 'history-size'
        ? '履歴または添付が試験書き出しの上限を超えています。'
        : '書き出せませんでした。旧端末でこのチャンネルを開き直してください。');
    } finally {
      if (controller.current === request) {
        controller.current = null;
        setBusy(false);
      }
    }
  }
  return <>
    <button type="button" className="covo-icon shrink-0" aria-label="移行用の履歴を書き出す" onClick={() => dialog.current?.showModal()}><Archive size={18} /></button>
    <dialog ref={dialog} aria-label="移行用の履歴を書き出す" className="covo-surface m-auto w-[min(92vw,26rem)] rounded-2xl p-5 backdrop:bg-black/65"
      onClose={() => { controller.current?.abort(); controller.current = null; setBusy(false); setResult(undefined); setError(''); }}>
      <div className="grid gap-3">
        <h2 className="font-bold">移行用の履歴を書き出す</h2>
        <p className="text-sm">この端末で読める履歴と、有効期限内に取得できた添付を暗号化して保存します。</p>
        {!result && <button type="button" className="covo-primary justify-self-start" disabled={busy} onClick={() => void start()}>{busy ? '書き出し中…' : '暗号化して書き出す'}</button>}
        {error && <p role="alert">{error}</p>}
        {result && <>
          <a className="covo-primary justify-self-start" href={result.url} download="covo-channel-export.json">書き出しファイルを保存</a>
          <label className="grid gap-1 text-sm">開くためのコード<input className="covo-field min-w-0 w-full" value={result.code} readOnly onFocus={event => event.currentTarget.select()} /></label>
          <p className="text-sm">コードはファイルと別に保管してください。</p>
        </>}
        <button type="button" className="covo-secondary justify-self-end" onClick={() => dialog.current?.close()}>閉じる</button>
      </div>
    </dialog>
  </>;
}
