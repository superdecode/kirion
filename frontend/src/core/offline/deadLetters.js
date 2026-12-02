/**
 * Pure caps for the dead-letter list (items the server rejected for good).
 * They live in IndexedDB under a key outside the snap: prefix, so clearSnapshots
 * keeps them.
 */
export const DEAD_LETTER_KEY = 'deadletters';
export const MAX_LETTERS = 500;
export const MAX_LETTER_BYTES = 5 * 1024 * 1024;

/** Approximate stored size: JSON length (chars) of the list. */
export function estimateBytes(letters) {
  try {
    return JSON.stringify(letters).length;
  } catch {
    return 0;
  }
}

/**
 * Keeps the newest letters within both caps; the oldest are dropped and counted.
 * Never mutates the input.
 * @param {object[]} list oldest first
 * @param {{ maxCount?: number, maxBytes?: number }} [caps]
 * @returns {{ letters: object[], dropped: number }}
 */
export function capLetters(list, { maxCount = MAX_LETTERS, maxBytes = MAX_LETTER_BYTES } = {}) {
  let letters = (list || []).slice(-maxCount);
  let bytes = estimateBytes(letters);
  let start = 0;
  // Always keep at least the newest letter, even when it alone is large.
  while (bytes > maxBytes && letters.length - start > 1) {
    bytes -= estimateBytes(letters[start]) + 1;
    start += 1;
  }
  letters = letters.slice(start);
  return { letters, dropped: (list || []).length - letters.length };
}
