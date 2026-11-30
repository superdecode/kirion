import { describe, it, expect, beforeEach } from 'vitest';
import {
  shouldGoOffline, recordNetworkFailure, recordNetworkSuccess, nextProbeResult, probeBackend,
} from './connectionMonitor';

describe('connectionMonitor', () => {
  beforeEach(() => recordNetworkSuccess());

  it('goes offline only at 3 consecutive failures', () => {
    expect(shouldGoOffline(0)).toBe(false);
    expect(shouldGoOffline(2)).toBe(false);
    expect(shouldGoOffline(3)).toBe(true);
  });

  it('recordNetworkFailure reports the threshold crossing once', () => {
    expect([recordNetworkFailure(), recordNetworkFailure(), recordNetworkFailure(), recordNetworkFailure()])
      .toEqual([false, false, true, false]);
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

  it('probeBackend treats any HTTP answer as reachable and a throw as unreachable', async () => {
    expect(await probeBackend('/api/', async () => ({ status: 503 }))).toEqual({ reachable: true });
    expect(await probeBackend('/api/', async () => { throw new TypeError('fail'); })).toEqual({ reachable: false });
  });
});
