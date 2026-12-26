import { useLayoutEffect, useRef, useState } from 'react';
import { serializeAttachments, type DmAttachment } from '../crypto/dmAttachment';
import { CHAT_ATTACHMENT_BATCH, CHAT_ATTACHMENT_MAX_BYTES } from '../security/attachmentLimits';
import { attachmentMediaKind, compressAttachmentMedia } from '../utils/attachmentMedia';
import { attachmentPreviewType } from '../utils/attachmentPreview';
import { encodeSecureMessageAction } from '../utils/secureMessageActions';

export type AttachmentDraft = { id: string; file: File };
type Post = { id: string; text: string };

export function useAttachmentComposer(enabled: boolean, onError: (message: string) => void) {
  const [files, setFiles] = useState<AttachmentDraft[]>([]);
  const [original, setOriginal] = useState(false);
  const [processing, setProcessing] = useState('');
  const [notice, setNotice] = useState('');
  const inFlight = useRef<AbortController | null>(null);
  const uploaded = useRef(new Map<string, DmAttachment>());
  const compatibility = useRef(new Map<string, DmAttachment>());
  const prepared = useRef(new Map<string, { file: File; original: boolean; fallback: boolean }>());
  const selection = useRef(files);
  const canUse = useRef(enabled);
  useLayoutEffect(() => {
    canUse.current = enabled;
    if (!enabled) inFlight.current?.abort();
  }, [enabled]);
  useLayoutEffect(() => () => { canUse.current = false; inFlight.current?.abort(); }, []);

  function clear() {
    inFlight.current?.abort();
    selection.current = [];
    uploaded.current.clear();
    compatibility.current.clear();
    prepared.current.clear();
    setFiles([]);
    setOriginal(false);
    setNotice('');
  }

  function add(incoming: File[]) {
    if (!canUse.current || inFlight.current) return;
    setNotice('');
    const eligible = incoming.filter(file => file.size > 0 && file.size <= CHAT_ATTACHMENT_MAX_BYTES);
    const remaining = CHAT_ATTACHMENT_BATCH - selection.current.length;
    onError(eligible.length !== incoming.length ? '空のファイルや48 MiBを超えるファイルは添付できません。'
      : eligible.length > remaining ? '一度に添付できるファイルは5件までです。' : '');
    selection.current = [...selection.current, ...eligible.slice(0, remaining).map(file => ({ id: crypto.randomUUID(), file }))];
    setFiles(selection.current);
  }

  function remove(id: string) {
    if (inFlight.current) return;
    uploaded.current.delete(id);
    prepared.current.delete(id);
    selection.current = selection.current.filter(file => file.id !== id);
    setFiles(selection.current);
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
            item = {file: entry.file, original, fallback: false};
            if (!original && kind) {
              setProcessing(`圧縮中 ${index + 1}/${chosen.length}`);
              try { item.file = await compressAttachmentMedia(entry.file, signal); }
              catch { signal.throwIfAborted(); item.fallback = true; }
            }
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
      if (usedOriginal) setNotice('圧縮できなかったファイルはオリジナルで送信しました。');
      return true;
    } finally {
      inFlight.current = null;
      setProcessing('');
    }
  }

  return { files, original, setOriginal, processing, notice, add, remove, clear, send,
    qualityLocked: uploaded.current.size > 0 };
}
