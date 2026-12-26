import { useRef, useState } from 'react';
import { CHAT_ATTACHMENT_BATCH, CHAT_ATTACHMENT_MAX_BYTES } from '../security/attachmentLimits';

export type AttachmentDraft = { id: string; file: File };

export function useAttachmentSelection(canEdit: () => boolean, onError: (message: string) => void,
  onSelectionChange: () => void, onRemove?: (id: string) => void) {
  const [files, setFiles] = useState<AttachmentDraft[]>([]);
  const [original, setOriginal] = useState(false);
  const selection = useRef(files);

  function update(next: AttachmentDraft[]) {
    selection.current = next;
    setFiles(next);
  }

  function clear(resetQuality = true) {
    update([]);
    if (resetQuality) setOriginal(false);
  }

  function add(incoming: File[]) {
    if (!canEdit()) return;
    onSelectionChange();
    const eligible = incoming.filter(file => file.size > 0 && file.size <= CHAT_ATTACHMENT_MAX_BYTES);
    const remaining = CHAT_ATTACHMENT_BATCH - selection.current.length;
    onError(eligible.length !== incoming.length ? '空のファイルや48 MiBを超えるファイルは添付できません。'
      : eligible.length > remaining ? '一度に添付できるファイルは5件までです。' : '');
    update([...selection.current, ...eligible.slice(0, remaining).map(file => ({ id: crypto.randomUUID(), file }))]);
  }

  function remove(id: string) {
    if (!canEdit()) return;
    onRemove?.(id);
    update(selection.current.filter(file => file.id !== id));
  }

  return { files, original, setOriginal, selection, add, remove, clear };
}
