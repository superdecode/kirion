/**
 * Change-signature maps used to skip unchanged snapshot rewrites. They are
 * registered here so clearSnapshots can reset them: after a clear the stored
 * copy is gone, and a stale signature would keep the next write from happening.
 */
const maps = new Set();

/** @returns {Map<string, { sig: string, at: number }>} */
export function createSignatureMap() {
  const map = new Map();
  maps.add(map);
  return map;
}

export function resetSignatures() {
  for (const map of maps) map.clear();
}
