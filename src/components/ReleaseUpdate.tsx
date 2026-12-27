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
  const attempt = useRef<AbortController | null>(null);
  const changed = useRef(false);
  const offered = useRef<Awaited<ReturnType<typeof readRelease>> | undefined>(undefined);

  useEffect(() => {
    const found = (event: Event) => {
      const release = (event as CustomEvent<Awaited<ReturnType<typeof readRelease>>>).detail;
      const available = hasNewRelease(release, version);
      offered.current = available ? release : undefined;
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
          setFailed(false);
          setStatus('ready');
        } else {
          offered.current = undefined;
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
  return <aside aria-label="Covo の更新" className="fixed inset-x-3 top-[calc(env(safe-area-inset-top)+0.75rem)] z-[100] mx-auto flex max-w-md flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] p-3 text-[var(--dc-text-primary)] shadow-lg sm:inset-x-auto sm:right-4">
    <div role="status" className="min-w-0 flex-1 basis-44">
      <p className="text-sm font-semibold">{status === 'applying' ? 'Covo を更新しています' : 'Covo の更新があります'}</p>
      {offline ? <p role="alert" className="mt-1 text-xs">オフラインです。接続が戻ってから更新してください。</p>
        : failed && <p role="alert" className="mt-1 text-xs">更新を確認できませんでした。接続を確認してもう一度お試しください。</p>}
      <p className="mt-1 text-xs text-[var(--dc-text-secondary)]">更新すると画面を再読み込みします。入力中の内容をご確認ください。</p>
    </div>
    <button type="button" className="covo-icon shrink-0" aria-label="更新通知を閉じる" disabled={status === 'applying'} onClick={() => setStatus('idle')}>×</button>
    <button type="button" className="covo-primary shrink-0" disabled={offline || status === 'applying'} onClick={update}>今すぐ更新</button>
  </aside>;
}
