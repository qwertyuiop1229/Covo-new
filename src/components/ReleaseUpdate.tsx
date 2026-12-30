import { ArrowUpCircle, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { recordDiagnostic } from '../security/diagnostics';
import { DEMO_ONLY } from '../buildMode';
import { version } from '../../package.json';
import { currentRelease, hasNewRelease, readRelease, releaseAvailableEvent, reloadRelease } from '../utils/appRelease';

// Reloads are handled by controllerchange so other tabs can keep their drafts.
function onNeedReload() {}

export function ReleaseUpdate() {
  const [status, setStatus] = useState<'idle' | 'waiting' | 'ready' | 'applying'>('idle');
  const [failed, setFailed] = useState(false);
  const [offline, setOffline] = useState(false);
  const [offeredVersion, setOfferedVersion] = useState<string>();
  const attempt = useRef<AbortController | null>(null);
  const changed = useRef(false);
  const offered = useRef<Awaited<ReturnType<typeof readRelease>> | undefined>(undefined);

  useEffect(() => {
    const found = (event: Event) => {
      const release = (event as CustomEvent<Awaited<ReturnType<typeof readRelease>>>).detail;
      const available = hasNewRelease(release, version);
      offered.current = available ? release : undefined;
      setOfferedVersion(available ? release.version : undefined);
      setFailed(false);
      setStatus(value => value === 'applying' ? value : available ? 'ready' : 'idle');
    };
    window.addEventListener(releaseAvailableEvent, found);
    return () => window.removeEventListener(releaseAvailableEvent, found);
  }, []);

  useEffect(() => {
    if (DEMO_ONLY || !import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    const workers = navigator.serviceWorker;
    const subscriptions = new AbortController();
    let registration: ServiceWorkerRegistration | undefined;
    let installation: ServiceWorker | null = null;
    let previouslyControlled = Boolean(workers.controller);
    const checked = new WeakSet<ServiceWorker>();
    const offerUpdate = () => {
      if (subscriptions.signal.aborted) return;
      if (!currentRelease()) {
        setStatus(current => current === 'idle' ? 'waiting' : current);
        return;
      }
      const candidate = registration?.waiting ?? workers.controller;
      if (!candidate || checked.has(candidate)) return;
      checked.add(candidate);
      void readRelease(AbortSignal.any([subscriptions.signal, AbortSignal.timeout(10_000)])).then(release => {
        if (subscriptions.signal.aborted || attempt.current) return;
        if (hasNewRelease(release, version)) {
          offered.current = release;
          setOfferedVersion(release.version);
          setFailed(false);
          setStatus('ready');
        } else {
          offered.current = undefined;
          setOfferedVersion(undefined);
          setFailed(false);
          setStatus('idle');
          if (registration?.waiting === candidate) candidate.postMessage({ type: 'SKIP_WAITING' });
        }
      }).catch(() => checked.delete(candidate));
    };
    const inspectWaiting = () => {
      const next = registration?.installing ?? null;
      if (next !== installation) {
        installation?.removeEventListener('statechange', inspectWaiting);
        installation = next;
        installation?.addEventListener('statechange', inspectWaiting, { signal: subscriptions.signal });
      }
      if (workers.controller && registration?.waiting?.state === 'installed') offerUpdate();
    };
    const observeRegistration = (candidate?: ServiceWorkerRegistration) => {
      if (!candidate || subscriptions.signal.aborted) return;
      if (candidate !== registration) {
        registration?.removeEventListener('updatefound', inspectWaiting);
        registration = candidate;
        registration.addEventListener('updatefound', inspectWaiting, { signal: subscriptions.signal });
      }
      inspectWaiting();
    };
    const onControllerChange = () => {
      if (!workers.controller) return;
      if (currentRelease()) { previouslyControlled = true; offerUpdate(); return; }
      if (previouslyControlled) {
        changed.current = true;
        setFailed(false);
        if (attempt.current && navigator.onLine && !document.hidden) {
          attempt.current.abort();
          attempt.current = null;
          window.location.reload();
        } else {
          attempt.current?.abort();
          attempt.current = null;
          setStatus('ready');
        }
      }
      previouslyControlled = true;
    };
    workers.addEventListener('controllerchange', onControllerChange, { signal: subscriptions.signal });
    window.addEventListener('online', inspectWaiting, { signal: subscriptions.signal });
    document.addEventListener('visibilitychange', inspectWaiting, { signal: subscriptions.signal });
    void workers.ready.then(observeRegistration).catch(() => {});
    registerSW({
      immediate: true,
      onNeedRefresh: offerUpdate,
      onRegisteredSW: (_url, candidate) => observeRegistration(candidate),
      onNeedReload,
      onRegisterError: () => recordDiagnostic('pwa', 'registration-failed'),
    });
    return () => {
      subscriptions.abort();
      attempt.current?.abort();
      attempt.current = null;
    };
  }, []);

  async function update() {
    if (attempt.current) return;
    if (!navigator.onLine) { setOffline(true); return; }
    const controller = new AbortController();
    attempt.current = controller;
    setFailed(false);
    setStatus('applying');
    const retry = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      attempt.current = null;
      setFailed(true);
      setStatus(changed.current ? 'ready' : 'waiting');
    };
    // A stalled activation must not reload a draft later without a fresh click.
    const timeout = window.setTimeout(retry, 12_000);
    window.addEventListener('offline', retry, { signal: controller.signal });
    controller.signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true });
    try {
      if (currentRelease() || offered.current) {
        const release = await readRelease(controller.signal);
        if (controller.signal.aborted || document.hidden) { retry(); return; }
        if (!hasNewRelease(release, version)) {
          controller.abort();
          attempt.current = null;
          offered.current = undefined;
          setOfferedVersion(undefined);
          setStatus('idle');
          return;
        }
        controller.abort();
        attempt.current = null;
        // The production worker handles notifications and does not cache app code.
        void navigator.serviceWorker?.getRegistration().then(registration => {
          registration?.waiting?.postMessage({ type: 'SKIP_WAITING' });
        }).catch(() => {});
        reloadRelease(release.revision);
        return;
      }
      const registration = await navigator.serviceWorker.getRegistration();
      if (controller.signal.aborted) return;
      if (document.hidden || !navigator.onLine) { retry(); return; }
      const waiting = registration?.waiting;
      if (!waiting || waiting.state !== 'installed') {
        if (changed.current && registration?.active) {
          controller.abort();
          attempt.current = null;
          window.location.reload();
        } else retry();
        return;
      }
      waiting.addEventListener('statechange', () => {
        if (waiting.state === 'redundant') retry();
      }, { signal: controller.signal });
      waiting.postMessage({ type: 'SKIP_WAITING' });
    } catch {
      retry();
    }
  }

  const visible = status !== 'idle';
  useEffect(() => {
    if (!visible) return;
    const connectivity = () => setOffline(!navigator.onLine);
    connectivity();
    window.addEventListener('online', connectivity);
    window.addEventListener('offline', connectivity);
    return () => {
      window.removeEventListener('online', connectivity);
      window.removeEventListener('offline', connectivity);
    };
  }, [visible]);

  if (!visible) return null;
  return <aside aria-label="Covo の更新" className="covo-release-notice">
    <div className="covo-release-notice-heading">
      <span className="covo-release-notice-icon" aria-hidden="true"><ArrowUpCircle size={20}/></span>
      <div role="status" className="min-w-0">
        <p className="font-semibold">{status === 'applying' ? 'Covo を更新しています' : 'Covo の更新があります'}</p>
        {offeredVersion&&<p className="covo-release-version">バージョン {offeredVersion}</p>}
      </div>
      <button type="button" className="covo-icon" aria-label="更新通知を閉じる" disabled={status === 'applying'} onClick={() => setStatus('idle')}><X size={17}/></button>
    </div>
    <p className="covo-release-notice-message">更新すると画面を再読み込みします。</p>
    {offline ? <p role="alert" className="covo-release-notice-message">オフラインです。接続が戻ってから更新してください。</p>
      : failed && <p role="alert" className="covo-release-notice-message">更新を確認できませんでした。接続を確認してもう一度お試しください。</p>}
    <div className="covo-release-notice-actions">
      <button type="button" className="covo-primary" disabled={offline || status === 'applying'} onClick={update}>今すぐ更新</button>
    </div>
  </aside>;
}
