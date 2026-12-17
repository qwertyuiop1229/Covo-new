// Token lookup may still be pending before fetch can observe the abort.
export async function withRequestDeadline<T>(parent: AbortSignal, run: (signal: AbortSignal) => Promise<T>, timeout = 15000): Promise<T> {
  parent.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(parent.reason);
  parent.addEventListener('abort', cancel, { once: true });
  const timer = window.setTimeout(() => controller.abort(new DOMException('Request timeout', 'TimeoutError')), timeout);
  const { signal } = controller;
  try {
    const stopped = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    return await Promise.race([run(signal), stopped]);
  } finally {
    window.clearTimeout(timer);
    parent.removeEventListener('abort', cancel);
  }
}

