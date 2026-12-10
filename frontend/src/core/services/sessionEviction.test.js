import { describe, it, expect } from 'vitest'
import { pollDelayMs, secondsRemaining, nextDeadline, formatCountdown, decideAtDeadline, shouldShowSharedNotice, sharedLockSeconds, POLL_OK_MS, POLL_EVICTING_MS } from './sessionEviction'

describe('sessionEviction helpers', () => {
  it('polls faster while a countdown is running', () => {
    expect(pollDelayMs(false)).toBe(POLL_OK_MS)
    expect(pollDelayMs(true)).toBe(POLL_EVICTING_MS)
  })

  it('rounds seconds up and never goes negative', () => {
    expect(secondsRemaining(10_500, 10_000)).toBe(1)
    expect(secondsRemaining(11_000, 10_000)).toBe(1)
    expect(secondsRemaining(10_000, 10_000)).toBe(0)
    expect(secondsRemaining(9_000, 10_000)).toBe(0)
  })

  describe('nextDeadline', () => {
    it('clears the countdown when the session is fine', () => {
      expect(nextDeadline(5_000, { state: 'ok' }, 1_000)).toBeNull()
      expect(nextDeadline(null, null, 1_000)).toBeNull()
    })
    it('starts a countdown from the server seconds', () => {
      expect(nextDeadline(null, { state: 'evicting', secondsLeft: 60 }, 1_000)).toBe(61_000)
    })
    it('never extends a running countdown', () => {
      expect(nextDeadline(30_000, { state: 'evicting', secondsLeft: 55 }, 1_000)).toBe(30_000)
      expect(nextDeadline(90_000, { state: 'evicting', secondsLeft: 20 }, 1_000)).toBe(21_000)
    })
    it('expired means now', () => {
      expect(nextDeadline(null, { state: 'expired', secondsLeft: 0 }, 7_000)).toBe(7_000)
    })
  })

  it('signs out only when nothing is left to send', () => {
    expect(decideAtDeadline({ pending: 0 })).toBe('logout')
    expect(decideAtDeadline({ pending: 3 })).toBe('hold')
  })

  describe('shouldShowSharedNotice', () => {
    const base = { shared: true, visible: false, lastDismissedAt: 0, now: 1_000_000 }
    it('shows right away the first time the account is shared', () => {
      expect(shouldShowSharedNotice(base)).toBe(true)
    })
    it('waits 2 minutes after the user dismisses it', () => {
      expect(shouldShowSharedNotice({ ...base, lastDismissedAt: 1_000_000 - 119_000 })).toBe(false)
      expect(shouldShowSharedNotice({ ...base, lastDismissedAt: 1_000_000 - 120_000 })).toBe(true)
    })
    it('holds back while a scan or any input is in progress and shows once it stops', () => {
      expect(shouldShowSharedNotice({ ...base, lastActivityAt: 1_000_000 - 2_000 })).toBe(false)
      expect(shouldShowSharedNotice({ ...base, lastActivityAt: 1_000_000 - 7_999 })).toBe(false)
      expect(shouldShowSharedNotice({ ...base, lastActivityAt: 1_000_000 - 8_000 })).toBe(true)
    })
    it('never shows when the account is not shared or it is already visible', () => {
      expect(shouldShowSharedNotice({ ...base, shared: false })).toBe(false)
      expect(shouldShowSharedNotice({ ...base, visible: true })).toBe(false)
    })
  })

  it('blocks longer each time the reminder comes back, up to a cap', () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(sharedLockSeconds)).toEqual([5, 10, 20, 40, 60, 60, 60])
    expect(sharedLockSeconds(0)).toBe(5)
  })

  it('formats m:ss', () => {
    expect(formatCountdown(60)).toBe('1:00')
    expect(formatCountdown(9)).toBe('0:09')
    expect(formatCountdown(-3)).toBe('0:00')
  })
})
