import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { isPulseBroken } from '../services/pulseTracker'

/**
 * Polls a tiny "did anything change" endpoint and hands each answer to onPulse, which
 * decides (with a pulse tracker) whether the real list must be downloaded again.
 * Replaces refetchInterval on big lists. Pauses in background tabs and while offline.
 */
export function usePulseSync({ queryKey, fetchPulse, enabled, intervalMs, onPulse, onBroken }) {
  const onPulseRef = useRef(onPulse)
  onPulseRef.current = onPulse
  const onBrokenRef = useRef(onBroken)
  onBrokenRef.current = onBroken

  const { data, dataUpdatedAt, error, errorUpdatedAt } = useQuery({
    queryKey,
    queryFn: fetchPulse,
    enabled,
    refetchInterval: enabled ? intervalMs : false,
    refetchIntervalInBackground: false,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })

  // dataUpdatedAt, not data: an unchanged answer is structurally shared (same reference),
  // and a list download that failed must be retried on the next probe.
  useEffect(() => {
    if (data) onPulseRef.current(data)
  }, [dataUpdatedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  // If the probe itself is broken, behave like the old polling instead of freezing.
  useEffect(() => {
    if (error && isPulseBroken(error)) onBrokenRef.current?.()
  }, [errorUpdatedAt]) // eslint-disable-line react-hooks/exhaustive-deps
}
