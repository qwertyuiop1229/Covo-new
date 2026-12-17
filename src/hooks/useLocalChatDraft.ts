import { useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { localChatDraft } from '../utils/localChatState';

export function useLocalChatDraft(namespace: string, uid: string, room: string, enabled: boolean) {
  const store = useMemo(() => localChatDraft(namespace, uid, room), [namespace, uid, room]);
  const [text, setText] = useState('');
  const [storageFailed, setStorageFailed] = useState(false);
  const current = useRef('');
  const version = useRef(0);
  const session = useRef<object | undefined>(undefined);

  useLayoutEffect(() => {
    const active = {};
    session.current = active;
    current.current = '';
    setText('');
    setStorageFailed(false);
    if (enabled) {
      const initial = version.current;
      void store.read().then((saved) => {
        if (session.current !== active || initial !== version.current) return;
        current.current = saved;
        setText(saved);
      }).catch(() => { if (session.current === active && initial === version.current) setStorageFailed(true); });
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
    void store.write(next).then(
      () => { if (session.current === active && edit === version.current) setStorageFailed(false); },
      () => { if (session.current === active && edit === version.current) setStorageFailed(true); },
    );
  }

  return [enabled ? text : '', update, storageFailed] as const;
}
