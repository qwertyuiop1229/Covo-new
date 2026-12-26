export function startupRecoveryUrl() {
  const url = new URL(location.href);
  url.searchParams.set('covo-retry', '1');
  return url.href;
}
