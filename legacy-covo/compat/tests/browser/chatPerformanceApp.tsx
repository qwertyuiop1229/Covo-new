import '../../../../src/internal.css';
import '../../../../src/workspace.css';
import { createRoot } from 'react-dom/client';
import { useEffect, useLayoutEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import type { AccountRestrictions } from '../../../../src/types/accountAccess';
import { SecureDm } from '../../../../src/components/SecureDm';
import { SecureGroupChat } from '../../../../src/components/SecureGroupChat';
import type { Server } from '../../../../src/types/covo';
import { createBenchmarkReplacement, materializeBenchmarkMlsDevice, db, mode, peer, provisionBenchmarkDevice, serverId, thread, uid, user } from './chatPerformanceEnvironment';
import '../../../../src/index.css';

const server: Server = {
  id: serverId, name: 'Local benchmark', shortName: 'QA', description: '', accentColor: '#666666',
  ownerId: thread.split('__')[0], channels: [], categories: [], memberIds: new URLSearchParams(location.search).get('crowd') === '20' ? Array.from('abcdefghijklmnopqrst', letter=>letter+uid.slice(1)) : [uid, peer],
};

const device = provisionBenchmarkDevice();
Object.assign(window, { benchmarkDevice: device, createBenchmarkReplacement, materializeBenchmarkMlsDevice });
window.dmInboxWork = [];
window.recordDmInboxWork = (snapshot, scanned, processed) => window.dmInboxWork.push({ snapshot, scanned, processed });
let trackBodies = false;
let trackSave = false;
let stopObserving = () => {};

window.benchmarkBodyRender = (text) => {
  if (trackBodies && text.startsWith('benchmark-')) window.measured.bodies++;
};
window.benchmarkQueueSaved = () => {
  if (trackSave) window.measured.saved ??= performance.timeOrigin + performance.now();
};

window.setBenchmarkVisibility = (hidden) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  const at = performance.timeOrigin + performance.now();
  document.dispatchEvent(new Event('visibilitychange'));
  return at;
};

window.armBenchmark = (operation, marker, composer) => {
  const epoch = () => performance.timeOrigin + performance.now();
  const cutoff = performance.now() + 10_000;
  stopObserving();
  const measured: Window['measured'] = { bodies: 0 };
  window.measured = measured;
  trackBodies = true;
  trackSave = Boolean(composer);
  let scheduled = false;
  function query() {
    const body = Array.from(document.querySelectorAll<HTMLElement>('article .covo-message-body'))
      .find((entry) => entry.textContent === marker);
    const element = operation === 'reaction' ? body?.closest('article')?.querySelector('[aria-label="👍 1件"]') : body;
    return { body, element };
  }
  const observer = new MutationObserver(() => {
    if (document.hidden || measured.dom !== undefined) return;
    const { body, element } = query();
    const reached = operation === 'ready' ? document.querySelector<HTMLTextAreaElement>(marker)?.disabled === false
      : operation === 'delete' ? !body : Boolean(element);
    if (reached) { measured.dom = epoch(); observer.disconnect(); }
  });
  observer.observe(document.getElementById('root')!, { subtree: true, childList: true, attributes: true, characterData: true });
  stopObserving = () => observer.disconnect();
  function frame() {
    if (window.measured !== measured || performance.now() > cutoff) { observer.disconnect(); return; }
    if (document.hidden) { requestAnimationFrame(frame); return; }
    if (composer && measured.cleared === undefined && document.querySelector<HTMLTextAreaElement>(composer)?.value === '') {
      measured.cleared = epoch();
    }
    const { body, element } = query();
    const container = element?.closest('.covo-message-list');
    const bounds = element?.getBoundingClientRect();
    const clip = container?.getBoundingClientRect();
    const visible = bounds && bounds.width > 0 && bounds.height > 0 && bounds.bottom > Math.max(0, clip?.top ?? 0)
      && bounds.top < Math.min(innerHeight, clip?.bottom ?? innerHeight);
    const reached = operation === 'ready' ? document.querySelector<HTMLTextAreaElement>(marker)?.disabled === false
      : operation === 'delete' ? !body : visible;
    if (reached && !scheduled) {
      scheduled = true;
      measured.dom ??= epoch();
      observer.disconnect();
      // The browser has a rendering opportunity between animation frames.
      requestAnimationFrame(() => {
        measured.shown = epoch();
        if (window.measured === measured) { trackBodies = false; trackSave = false; }
      });
    }
    if (!reached || (composer && measured.cleared === undefined)) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
};
function BenchmarkChat() {
  const [open, setOpen] = useState(true);
  const [restrictions, setRestrictions] = useState<AccountRestrictions | null>();
  useEffect(() => {
    if (mode === 'dm') return;
    return onSnapshot(doc(db, 'accountRestrictions', uid), { includeMetadataChanges: true }, snapshot => {
      setRestrictions(snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites ? undefined
        : (snapshot.data() as AccountRestrictions | undefined) ?? null);
    }, () => setRestrictions(undefined));
  }, []);
  useLayoutEffect(() => { window.setBenchmarkChatOpen = setOpen; }, []);
  return <div className="flex h-dvh">
    {mode === 'dm' ? open && <SecureDm user={user} peerId={peer} thread={thread} name="Benchmark DM"
      profiles={{}} legacy={[]} blocked={false} menu={() => {}} />
      : open && <SecureGroupChat sessionRestrictions={{ current: restrictions }} user={user} server={serverId} channel="general" serverName={server.name} name="Benchmark MLS"
        serverState={server} profiles={{}} legacy={[]} menu={() => {}} loadProfiles={async () => {}} />}
  </div>;
}

void device.then(() => {
  createRoot(document.getElementById('root')!).render(<BenchmarkChat />);
});
