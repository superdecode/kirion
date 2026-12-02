import { describe, it, expect } from 'vitest'
import { retryOutcome } from './retryConnection'

describe('retryOutcome', () => {
  it('stays offline when the probe fails', () => {
    expect(retryOutcome({ reachable: false, manualOffline: false })).toBe('unreachable')
    expect(retryOutcome({ reachable: false, manualOffline: true, leaveManual: true })).toBe('unreachable')
  })
  it('goes online only when automatic offline and reachable', () => {
    expect(retryOutcome({ reachable: true, manualOffline: false })).toBe('online')
  })
  it('keeps manual offline unless the operator chose to leave', () => {
    expect(retryOutcome({ reachable: true, manualOffline: true })).toBe('stay_manual')
    expect(retryOutcome({ reachable: true, manualOffline: true, leaveManual: true })).toBe('leave_manual')
  })
})
