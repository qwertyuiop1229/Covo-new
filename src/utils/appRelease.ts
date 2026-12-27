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
