/**
 * Lets the offline layer read the logged-in owner ({ tenantId, userId }) without
 * importing authStore (which would be circular). authStore registers the getter.
 */
let getter = () => null;
let pendingProbe = null;

export function setCurrentOwnerGetter(fn) {
  getter = typeof fn === 'function' ? fn : () => null;
}

/** @returns {{ tenantId: string|number, userId: string|number } | null} */
export function getCurrentOwner() {
  try {
    return getter() || null;
  } catch {
    return null;
  }
}

/**
 * Canonical owner of a user object. ONE tenant key is used everywhere: the slug
 * when the user has one, else tenant_id. The login payload only carries the slug,
 * the JWT carries slug and a UUID tenant_id, /auth/me carries neither (the stored
 * user keeps what login gave it), so preferring the slug makes the three shapes
 * of the same person produce the same owner.
 * @param {{ id?: unknown, slug?: unknown, tenant_id?: unknown, tenantId?: unknown } | null | undefined} user
 */
export function normalizeOwner(user) {
  if (!user) return null;
  const tenantId = user.slug ?? user.tenant_id ?? user.tenantId;
  const userId = user.id;
  if (tenantId == null || tenantId === '' || userId == null) return null;
  return { tenantId, userId };
}

/** Kept for existing callers; same as normalizeOwner. */
export const ownerFromUser = normalizeOwner;

/** Two owners match when both are known and equal. */
export function sameOwner(a, b) {
  return Boolean(a && b) && String(a.tenantId) === String(b.tenantId) && String(a.userId) === String(b.userId);
}

/**
 * Returns a copy of the item stamped with the owner. An existing stamp is kept,
 * and without a known owner the item is returned unstamped (treated as legacy).
 */
export function stampOwner(item, owner = getCurrentOwner()) {
  if (!owner || item?.owner) return item;
  return { ...item, owner };
}

/** @returns {'mine'|'foreign'|'legacy'} legacy = persisted before items were stamped */
export function classifyOwnership(item, current) {
  if (!item?.owner) return 'legacy';
  return sameOwner(item.owner, current) ? 'mine' : 'foreign';
}

export function splitByOwner(items, current) {
  const out = { mine: [], foreign: [], legacy: [] };
  for (const item of items || []) out[classifyOwnership(item, current)].push(item);
  return out;
}

/** True when the item may be replayed by `current` (own or unstamped legacy). */
export function isReplayableBy(item, current) {
  return classifyOwnership(item, current) !== 'foreign';
}

/** offlineStore registers a probe: does `owner` still have pending items? */
export function setPendingOwnItemsProbe(fn) {
  pendingProbe = typeof fn === 'function' ? fn : null;
}

export function hasPendingOwnItems(owner) {
  try {
    return pendingProbe ? Boolean(pendingProbe(owner)) : false;
  } catch {
    return false;
  }
}
