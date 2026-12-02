import { useEffect } from 'react'
import { useDeadLetterStore } from '../stores/deadLetterStore'

/** Dead letters for the UI; loads the stored list the first time it is used. */
export function useDeadLetters() {
  const letters = useDeadLetterStore((s) => s.letters)
  const lost = useDeadLetterStore((s) => s.lost)
  const loaded = useDeadLetterStore((s) => s.loaded)
  useEffect(() => {
    if (!loaded) void useDeadLetterStore.getState().load()
  }, [loaded])
  return { letters, lost, loaded, count: letters.length }
}
