export function currentRelease() {
  return document.querySelector<HTMLMetaElement>('meta[name="covo-release"]')?.content;
}

export function releaseAsset(path: string) {
  const revision = currentRelease();
  return revision ? path + '?v=' + encodeURIComponent(revision) : path;
}

export function updateDestination(current: string, revision: string, nonce: string) {
  const url = new URL(current);
  url.searchParams.set('covo-update', revision + '.' + nonce);
  return url;
}

type Release = { version: string; revision: string };
export const releaseAvailableEvent = 'covo-release-available';

export async function readRelease(signal?: AbortSignal): Promise<Release> {
  const response = await fetch('/release.json', { cache: 'no-store', signal });
  if (!response.ok) throw Error('release');
  const release = await response.json();
  if (typeof release?.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(release.version)
    || typeof release.revision !== 'string' || !/^[a-f0-9]{64}$/.test(release.revision)) throw Error('release');
  return release;
}

export function hasNewRelease(published: Release, installed: string, revision = currentRelease()) {
  const remote = published.version.split('.').map(Number);
  const local = installed.split('.').map(Number);
  const part = remote.findIndex((value, index) => value !== local[index]);
  return part < 0 ? Boolean(revision && revision !== published.revision) : remote[part] > local[part];
}

export function reloadRelease(revision: string) {
  location.replace(updateDestination(location.href, revision, crypto.randomUUID()).href);
}

// A release URL stays in this tab until the correct startup bundle is reached.
export function confirmReleaseNavigation() {
  const url = new URL(location.href);
  const requested = url.searchParams.get('covo-update')?.match(/^([a-f0-9]{64})\.[a-z0-9.-]+$/i);
  if (!requested) return true;
  if (currentRelease() !== requested[1]) return false;
  url.searchParams.delete('covo-update');
  url.searchParams.delete('covo-update-retry');
  history.replaceState(history.state, '', url);
  return true;
}
