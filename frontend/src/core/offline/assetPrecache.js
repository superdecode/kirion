const ASSET_PREFIX = '/assets/';
export const PRECACHE_MESSAGE = 'PRECACHE_ASSETS';

/**
 * Builds the message that tells the service worker which built assets the page
 * already loaded, so a later offline reload can boot from the cache.
 * @param {{ resources?: (string|null|undefined)[], tags?: (string|null|undefined)[], origin: string }} input
 * @returns {{ type: string, urls: string[] } | null}
 */
export function buildPrecacheMessage({ resources = [], tags = [], origin }) {
  const seen = new Set();
  for (const raw of [...resources, ...tags]) {
    if (typeof raw !== 'string' || !raw) continue;
    let parsed;
    try {
      parsed = new URL(raw, origin);
    } catch {
      continue;
    }
    if (parsed.origin === origin && parsed.pathname.startsWith(ASSET_PREFIX)) seen.add(parsed.pathname);
  }
  return seen.size > 0 ? { type: PRECACHE_MESSAGE, urls: [...seen] } : null;
}

/** Collects loaded asset urls from the DOM and posts them to the active worker. */
export async function precacheLoadedAssets(registrationReady) {
  const registration = await registrationReady;
  const worker = registration && registration.active;
  if (!worker) return false;
  const message = buildPrecacheMessage({
    resources: performance.getEntriesByType('resource').map((e) => e.name),
    tags: [...document.querySelectorAll('script[src]:not([nomodule]), link[rel="stylesheet"][href], link[rel="modulepreload"][href]')]
      .map((el) => el.src || el.href),
    origin: window.location.origin,
  });
  if (!message) return false;
  worker.postMessage(message);
  return true;
}
