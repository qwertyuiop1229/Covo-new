import { CheckCheck, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { AvatarWithStatus } from '../../src/components/AvatarWithStatus';
import { ChatEmojiText } from './ChatEmojiPicker';
import type { User } from '../../src/types/covo';

export function ReadReceipt({ readers, profiles, group, loadProfiles, fallbackName }: {
  readers?: string[];
  profiles: Record<string, User>;
  group?: boolean;
  loadProfiles?: (uids: string[]) => Promise<void>;
  fallbackName?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  if (!readers?.length) return null;

  return <div className="covo-read-receipt">
    <button type="button" className="covo-read-label" aria-haspopup="dialog"
      onClick={() => {
        dialog.current?.showModal();
        setOpen(true);
        const missing = readers.filter(uid => !profiles[uid]);
        if (missing.length && loadProfiles) {
          setLoading(true);
          const requests = [];
          for (let start = 0; start < missing.length; start += 25) requests.push(loadProfiles(missing.slice(start, start + 25)));
          void Promise.allSettled(requests).then(() => setLoading(false));
        }
      }}>
      <CheckCheck size={13} aria-hidden="true" />
      {group ? `既読 ${readers.length}` : '既読'}
    </button>
    <dialog ref={dialog} className="covo-read-dialog" aria-labelledby={title} onClose={() => setOpen(false)}
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
      {open && <div className="covo-read-dialog-content">
        <header className="flex items-center gap-3 px-4 py-3">
          <h2 id={title} className="flex-1 text-base font-semibold">読んだ人 <span className="ml-1 text-sm font-normal text-[var(--dc-text-muted)]">{readers.length}人</span></h2>
          <button type="button" className="covo-icon min-h-11 min-w-11" onClick={() => dialog.current?.close()} aria-label="閉じる"><X size={19} /></button>
        </header>
        <ul className="min-h-0 overflow-auto overscroll-contain px-3 pb-3">
          {readers.map(uid => {
            const profile = profiles[uid];
            const name = profile?.displayName || fallbackName || (loading ? '名前を読み込み中…' : '名前を表示できません');
            return <li key={uid} className="flex min-h-14 items-center gap-3 rounded-xl px-3">
              <AvatarWithStatus user={profile} size={36} showStatus={false} />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium"><ChatEmojiText text={name} inline /></p>
                {profile?.username && <p className="truncate text-xs text-[var(--dc-text-muted)]">@{profile.username}</p>}
              </div>
            </li>;
          })}
        </ul>
      </div>}
    </dialog>
  </div>;
}
