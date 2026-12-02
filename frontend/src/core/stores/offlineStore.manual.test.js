import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.stubGlobal('navigator', { onLine: true });
const memory = new Map();
vi.stubGlobal('localStorage', {
  getItem: (k) => memory.get(k) ?? null,
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
});
const { useOfflineStore } = await import('./offlineStore');

describe('manual offline mode', () => {
  beforeEach(() => useOfflineStore.getState().disableManualOffline());

  it('survives a network drop reported while it is active', () => {
    useOfflineStore.getState().enableManualOffline();
    useOfflineStore.getState().setOffline('browser_offline');
    expect(useOfflineStore.getState().manualOffline).toBe(true);
    expect(useOfflineStore.getState().status).toBe('offline');
  });

  it('still records an automatic offline when not manual', () => {
    useOfflineStore.getState().setOffline('browser_offline');
    expect(useOfflineStore.getState()).toMatchObject({
      status: 'offline', manualOffline: false, lastConnectionIssue: 'browser_offline',
    });
  });
});

describe('automatic offline cause', () => {
  beforeEach(() => useOfflineStore.getState().setOnline());

  it('setConnectionDegraded changes nothing once offline', () => {
    useOfflineStore.getState().setOffline('unstable');
    const before = useOfflineStore.getState();
    useOfflineStore.getState().setConnectionDegraded('network_failure');
    const after = useOfflineStore.getState();
    expect(after.lastConnectionIssue).toBe(before.lastConnectionIssue);
    expect(after.autoOfflineCause).toBe('unstable');
    expect(after.quality).toBe(before.quality);
  });

  it('setOnline and disableManualOffline clear the cause', () => {
    useOfflineStore.getState().setOffline('unstable');
    useOfflineStore.getState().setOnline();
    expect(useOfflineStore.getState().autoOfflineCause).toBeNull();
    useOfflineStore.getState().setOffline('unstable');
    useOfflineStore.getState().disableManualOffline();
    expect(useOfflineStore.getState().autoOfflineCause).toBeNull();
  });

  it('setOnline and disableManualOffline reset the failure counter', async () => {
    const { recordNetworkFailure, getNetworkFailureCount } = await import('../offline/connectionMonitor');
    recordNetworkFailure(); recordNetworkFailure();
    useOfflineStore.getState().setOnline();
    expect(getNetworkFailureCount()).toBe(0);
    recordNetworkFailure();
    useOfflineStore.getState().disableManualOffline();
    expect(getNetworkFailureCount()).toBe(0);
  });
});
