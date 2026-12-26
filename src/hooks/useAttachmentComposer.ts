import { useLayoutEffect, useRef, useState } from 'react';
import { serializeAttachments, type DmAttachment } from '../crypto/dmAttachment';
import { useAttachmentSelection } from './useAttachmentSelection';
import { attachmentMediaKind, attachmentOriginalNotice, prepareAttachmentMedia } from '../utils/attachmentMedia';
import { attachmentPreviewType } from '../utils/attachmentPreview';
import { encodeSecureMessageAction } from '../utils/secureMessageActions';

export type { AttachmentDraft } from './useAttachmentSelection';
type Post = { id: string; text: string };

export function useAttachmentComposer(enabled: boolean, onError: (message: string) => void) {
  const [processing, setProcessing] = useState('');
  const [notice, setNotice] = useState('');
  const inFlight = useRef<AbortController | null>(null);
  const uploaded = useRef(new Map<string, DmAttachment>());
  const compatibility = useRef(new Map<string, DmAttachment>());
  const prepared = useRef(new Map<string, { file: File; original: boolean; fallback: boolean }>());
  const canUse = useRef(enabled);
  const { files, original, setOriginal, selection, add, remove, clear: clearSelection } =
    useAttachmentSelection(() => canUse.current && !inFlight.current, onError, () => setNotice(''), id => {
      uploaded.current.delete(id);
      prepared.current.delete(id);
    });
  useLayoutEffect(() => {
    canUse.current = enabled;
    if (!enabled) inFlight.current?.abort();
  }, [enabled]);
  useLayoutEffect(() => () => { canUse.current = false; inFlight.current?.abort(); }, []);

  function clear() {
    inFlight.current?.abort();
    uploaded.current.clear();
    compatibility.current.clear();
    prepared.current.clear();
    clearSelection();
    setNotice('');
  }

  async function send(text: string, upload: (file: File, signal: AbortSignal) => Promise<DmAttachment>,
    commit: (posts: Post[]) => Promise<void>) {
    if (!canUse.current || !selection.current.length || inFlight.current) return false;
    const controller = new AbortController();
    inFlight.current = controller;
    const signal = controller.signal;
    const chosen = selection.current;
    const sets = new Map<string, {id: string; files: DmAttachment[]}>();
    let usedOriginal = false;
    try {
      for (const [index, entry] of chosen.entries()) {
        let metadata = uploaded.current.get(entry.id);
        if (metadata?.expiresAt && metadata.expiresAt <= Date.now()) metadata = undefined;
        const kind = attachmentMediaKind(entry.file);
        if (!metadata) {
          let item = prepared.current.get(entry.id);
          if (!item || item.original !== original) {
            if (!original && kind) setProcessing(`圧縮中 ${index + 1}/${chosen.length}`);
            item = await prepareAttachmentMedia(entry.file, original, signal);
            prepared.current.set(entry.id, item);
          }
          setProcessing(`ファイルを送信中 ${index + 1}/${chosen.length}`);
          metadata = await upload(item.file, signal);
          signal.throwIfAborted();
          uploaded.current.set(entry.id, metadata);
        }
        usedOriginal ||= prepared.current.get(entry.id)?.fallback === true;
        const category = kind ?? attachmentPreviewType(entry.file.name)?.kind ?? 'file';
        const group = sets.get(category) ?? { id: entry.id, files: [] };
        group.files.push(metadata);
        sets.set(category, group);
      }
      const posts: Post[] = [];
      async function pack(id: string, files: DmAttachment[]) {
        let notice: DmAttachment | undefined;
        if (files.every(file => file.continuation)) {
          notice = compatibility.current.get(id);
          if (!notice?.expiresAt || notice.expiresAt <= Date.now()) {
            const content = 'この添付は新しい形式で送信されています。Covoを更新してから、この会話を開いてください。';
            notice = await upload(new File([content], 'ファイルを開くにはCovoを更新してください.txt', {type:'text/plain'}), signal);
            compatibility.current.set(id, notice);
          }
        }
        return serializeAttachments(files, notice);
      }
      for (const group of sets.values()) {
        const encoded = await pack(group.id, group.files);
        if (encoded.length <= 2000) posts.push({ id: group.id, text: encoded });
        else {
          for (const [index, file] of group.files.entries()) {
            const id = index === 0 ? group.id : file.id;
            posts.push({ id, text: await pack(id, [file]) });
          }
        }
      }
      const tail = posts.at(-1)!;
      if (text.trim()) posts.push({ id: crypto.randomUUID(), text: encodeSecureMessageAction({ type: 'reply', target: tail.id, text }) });
      signal.throwIfAborted();
      await commit(posts);
      clear();
      if (usedOriginal) setNotice(attachmentOriginalNotice);
      return true;
    } finally {
      inFlight.current = null;
      setProcessing('');
    }
  }

  return { files, original, setOriginal, processing, notice, add, remove, clear, send,
    qualityLocked: uploaded.current.size > 0 };
}
