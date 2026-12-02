/**
 * Decides what the Surtido "Reintentar" button does after probing the backend.
 * A manual offline chosen by the operator is only left when they asked for it.
 * @param {{ reachable: boolean, manualOffline: boolean, leaveManual?: boolean }} input
 * @returns {'unreachable'|'stay_manual'|'leave_manual'|'online'}
 */
export function retryOutcome({ reachable, manualOffline, leaveManual = false }) {
  if (!reachable) return 'unreachable'
  if (!manualOffline) return 'online'
  return leaveManual ? 'leave_manual' : 'stay_manual'
}
