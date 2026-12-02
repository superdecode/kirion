import { useOfflineStore } from '../stores/offlineStore';

/**
 * cachedGet options for data that changes during the work (scans, counters, stock).
 * While the app is online a failed request must stay a failure: serving the saved
 * copy would replace newer data on screen, or classify boxes against old stock.
 * @template {object} T
 * @param {T} [opts]
 * @returns {T & { canFallback: () => boolean }}
 */
export const onlyWhenOffline = (opts) => ({
  ...opts,
  canFallback: () => useOfflineStore.getState().status === 'offline',
});
