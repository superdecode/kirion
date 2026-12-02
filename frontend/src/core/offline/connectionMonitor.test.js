import { describe, it, expect, beforeEach } from 'vitest';
import {
  shouldGoOffline, recordNetworkFailure, recordNetworkSuccess, nextProbeResult, probeBackend,
  shouldProbe, getNetworkFailureCount, UNSTABLE_REASON,
} from './connectionMonitor';

describe('connectionMonitor', () => {
  beforeEach(() => recordNetworkSuccess());

  it('goes offline only at 3 consecutive failures', () => {
    expect(shouldGoOffline(0)).toBe(false);
    expect(shouldGoOffline(2)).toBe(false);
    expect(shouldGoOffline(3)).toBe(true);
  });

  it('recordNetworkFailure trips at the threshold and stays tripped above it', () => {
    expect([recordNetworkFailure(), recordNetworkFailure(), recordNetworkFailure(), recordNetworkFailure()])
      .toEqual([false, false, true, true]);
    expect(getNetworkFailureCount()).toBe(4);
  });

  it('a success resets the streak', () => {
    recordNetworkFailure(); recordNetworkFailure();
    recordNetworkSuccess();
    expect(recordNetworkFailure()).toBe(false);
  });

  it('nextProbeResult is true only for a reachable probe', () => {
    expect(nextProbeResult({ reachable: true })).toBe(true);
    expect(nextProbeResult({ reachable: false })).toBe(false);
    expect(nextProbeResult(null)).toBe(false);
  });

  const json = (body) => async () => ({ ok: true, status: 200, json: async () => body });

  it('probeBackend requires ok and a JSON body {status: ok}', async () => {
    expect(await probeBackend('/api/', json({ status: 'ok', version: '1.0.0' }))).toEqual({ reachable: true });
    expect(await probeBackend('/api/', async () => ({ ok: false, status: 503, json: async () => ({ status: 'ok' }) }))).toEqual({ reachable: false });
    expect(await probeBackend('/api/', async () => ({ ok: false, status: 502 }))).toEqual({ reachable: false });
    expect(await probeBackend('/api/', async () => { throw new TypeError('fail'); })).toEqual({ reachable: false });
  });

  it('a captive portal answering 200 HTML does not count', async () => {
    const portal = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } });
    expect(await probeBackend('/api/', portal)).toEqual({ reachable: false });
    expect(await probeBackend('/api/', json({ status: 'degraded' }))).toEqual({ reachable: false });
    expect(await probeBackend('/api/', json(null))).toEqual({ reachable: false });
  });

  it('shouldProbe depends only on the automatic offline cause', () => {
    const base = { status: 'offline', manualOffline: false, autoOfflineCause: UNSTABLE_REASON, lastConnectionIssue: 'network_failure' };
    expect(shouldProbe(base)).toBe(true);
    expect(shouldProbe({ ...base, manualOffline: true })).toBe(false);
    expect(shouldProbe({ ...base, status: 'online' })).toBe(false);
    expect(shouldProbe({ ...base, autoOfflineCause: 'browser_offline' })).toBe(false);
  });
});
