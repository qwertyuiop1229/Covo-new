import { useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { localChatDraft } from '../utils/localChatState';

export function useLocalChatDraft(namespace: string, uid: string, room: string, enabled: boolean, scope?: string) {
  const store = useMemo(() => localChatDraft(namespace, uid, room, scope), [namespace, uid, room, scope]);
  const [text, setText] = useState('');
  const [storageFailed, setStorageFailed] = useState(false);
  const [loading, setLoading] = useState(enabled);
  const current = useRef('');
  const version = useRef(0);
  const session = useRef<object | undefined>(undefined);

  useLayoutEffect(() => {
    const active = {};
    session.current = active;
    current.current = '';
    setText('');
    setStorageFailed(false);
    setLoading(enabled);
    if (enabled) {
      const initial = version.current;
      void store.read().then((saved) => {
        if (session.current !== active || initial !== version.current) return;
        current.current = saved;
        setText(saved);
      }).catch(() => { if (session.current === active && initial === version.current) setStorageFailed(true); })
        .finally(() => { if (session.current === active) setLoading(false); });
    }
    return () => { session.current = undefined; };
  }, [store, enabled]);

  function update(value: SetStateAction<string>) {
    if (!enabled || !session.current) return;
    const next = typeof value === 'function' ? value(current.current) : value;
    if (next === current.current) return;
    const active = session.current;
    const edit = ++version.current;
    current.current = next;
    setText(next);
    void store.write(next.trim() ? next : '').then(
      () => { if (session.current === active && edit === version.current) setStorageFailed(false); },
      () => { if (session.current === active && edit === version.current) setStorageFailed(true); },
    );
  }

  function beginSend() {
    const active = session.current;
    if (!active || !current.current) return () => {};
    // Keep the stored text until the send finishes. A later edit owns its own record.
    const captured = store.capture(current.current).catch(() => {
      if (session.current === active) setStorageFailed(true);
      return undefined;
    });
    const submitted = ++version.current;
    current.current = '';
    setText('');
    return () => {
      void captured.then(iv => {
        if (version.current === submitted) return store.clearCaptured(iv);
      }).catch(() => {
        if (session.current === active && version.current === submitted) setStorageFailed(true);
      });
    };
  }

  return [enabled ? text : '', update, storageFailed, beginSend, loading] as const;
}
